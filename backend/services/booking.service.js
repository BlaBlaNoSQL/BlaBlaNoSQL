import crypto from "node:crypto";
import { bookingModel } from "../models/booking.model.js";
import { userModel } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { withCassandra } from "../utils/withCassandra.js";

const MAX_SEAT_RETRIES = 5;

/**
 * Business logic for trip bookings (Q13 and Q15 in docs/bases/requetes.md).
 * @param {object} [deps] Replaced in tests
 * @param {typeof bookingModel} [deps.bookings]
 * @param {typeof userModel} [deps.users]
 * @param {() => string} [deps.generateId]
 * @param {() => Date} [deps.now]
 */
export function createBookingService({
    bookings = bookingModel,
    users = userModel,
    generateId = () => crypto.randomUUID(),
    now = () => new Date(),
} = {}) {
    async function safeReleaseSlot(tripId, userId, bookingId) {
        try {
            return await bookings.releasePassengerSlot({ tripId, userId, bookingId });
        } catch (err) {
            // Preserve the original booking error instead of masking it with a cleanup failure
            console.error(`Cassandra: failed to release pending slot (${tripId}, ${userId}): ${err.message}`);
            return { outcome: "failed" };
        }
    }

    async function takeSeatsWithRetry(trip, seats) {
        let expectedSeatsLeft = trip.seatsLeft;
        let expectedVersion = trip.version ?? null;

        for (let attempt = 0; attempt < MAX_SEAT_RETRIES; attempt += 1) {
            const result = await withCassandra(() =>
                bookings.decrementTripSeats({
                    tripId: trip.tripId,
                    expectedSeatsLeft,
                    expectedVersion,
                    seats,
                }),
            );
            if (result.applied) return { seatsLeft: result.seatsLeft, version: result.version };

            if (result.currentStatus === null) {
                throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
            }
            if (result.currentStatus !== "planned") {
                throw AppError.conflict("Trip is not open for booking", "TRIP_NOT_PLANNED");
            }
            if (result.currentSeatsLeft < seats) {
                throw AppError.conflict("Not enough seats left", "NO_SEATS_LEFT");
            }
            expectedSeatsLeft = result.currentSeatsLeft;
            expectedVersion = result.currentVersion;
        }

        // docs/bases/requetes.md, Q13 step 2: 5 tries at most, then 503
        throw AppError.serviceUnavailable("Could not reserve seats due to concurrent bookings");
    }

    /**
     * Compensation step 2: gives the seats back, retrying on concurrent writes with the values read back.
     * @returns {Promise<{ seatsLeft: number, version: number } | null>} null when the trip is gone or the retries ran out
     */
    async function restoreSeatsWithRetry(tripId, seatsLeft, version, seats) {
        let expectedSeatsLeft = seatsLeft;
        let expectedVersion = version ?? null;

        for (let attempt = 0; attempt < MAX_SEAT_RETRIES; attempt += 1) {
            try {
                const result = await bookings.restoreTripSeats({ tripId, expectedSeatsLeft, expectedVersion, seats });
                if (result.applied) return { seatsLeft: result.seatsLeft, version: result.version };
                if (!result.exists) return null;
                expectedSeatsLeft = result.currentSeatsLeft;
                expectedVersion = result.currentVersion;
            } catch (err) {
                console.error(`Cassandra: failed to restore seats for trip ${tripId}: ${err.message}`);
                return null;
            }
        }
        console.error(`Cassandra: gave up restoring ${seats} seat(s) for trip ${tripId} after ${MAX_SEAT_RETRIES} tries`);
        return null;
    }

    async function syncSideEffects(eventType, trip, bookingId, seatsLeft, version, occurredAt) {
        try {
            await bookings.updateTripSeatsCopies({
                tripId: trip.tripId,
                driverId: trip.driverId,
                originKey: trip.originKey,
                destinationKey: trip.destinationKey,
                departureTime: trip.departureTime,
                seatsLeft,
            });
        } catch (err) {
            console.error(`Cassandra: failed to update seat copies for trip ${trip.tripId}: ${err.message}`);
        }

        try {
            const publish = eventType === "cancelled" ? bookings.publishBookingCancelled : bookings.publishBookingCreated;
            await publish({ bookingId, tripId: trip.tripId, seatsLeft, version, occurredAt });
        } catch (err) {
            console.error(`Redis: failed to publish booking.${eventType} for booking ${bookingId}: ${err.message}`);
        }
    }

    /**
     * Compensates Q13 steps 3/4 in the contract order (docs/bases/requetes.md):
     * 1. Release pending slot in bookings_by_trip first; if already confirmed, return true (do not undo).
     * 2. Only if released: restore seats (with retry, no status condition) and publish booking.cancelled.
     * 3. If step 3 had written bookings: cancel bookings and bookings_by_user.
     * @returns {Promise<boolean>} true if the booking was already confirmed (caller should answer 201)
     */
    async function compensateAfterSeatsTaken({ trip, bookingId, userId, seats, taken, bookingWritten, bookingCreatedAt }) {
        const release = await safeReleaseSlot(trip.tripId, userId, bookingId);
        if (release.outcome === "already_confirmed") return true;
        if (release.outcome !== "released") return false;

        const restored = await restoreSeatsWithRetry(trip.tripId, taken.seatsLeft, taken.version, seats);
        if (restored) {
            await syncSideEffects("cancelled", trip, bookingId, restored.seatsLeft, restored.version, now());
        }

        if (bookingWritten) {
            try {
                await bookings.cancelBooking({ bookingId });
                await bookings.writeBookingByUser({
                    userId,
                    createdAt: bookingCreatedAt,
                    bookingId,
                    tripId: trip.tripId,
                    seats,
                    status: "cancelled",
                });
            } catch (err) {
                console.error(`Cassandra: failed to cancel booking ${bookingId} during compensation: ${err.message}`);
            }
        }
        return false;
    }

    return {
        /**
         * Reserves one or more seats on a trip for the authenticated user (Q13).
         * @param {{ tripId: string, userId: string, seats?: number }} params
         */
        async reserve({ tripId, userId, seats = 1 }) {
            const trip = await withCassandra(() => bookings.findTripForBooking(tripId));
            if (!trip) throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
            if (trip.driverId === userId) throw AppError.forbidden("Cannot book your own trip");
            if (trip.status !== "planned") throw AppError.conflict("Trip is not open for booking", "TRIP_NOT_PLANNED");
            if (trip.seatsLeft < seats) throw AppError.conflict("Not enough seats left", "NO_SEATS_LEFT");

            const user = await withCassandra(() => users.findById(userId));
            if (!user) throw AppError.notFound("User not found", "USER_NOT_FOUND");

            const bookingId = generateId();
            const createdAt = now();

            // Step 1: claim the (trip, user) slot
            const claimed = await withCassandra(() =>
                bookings.claimPassengerSlot({
                    tripId,
                    userId,
                    bookingId,
                    firstName: user.firstName,
                    lastName: user.lastName,
                    seats,
                    createdAt,
                }),
            );
            if (!claimed) throw AppError.conflict("You already have a booking for this trip", "ALREADY_BOOKED");

            // Step 2: decrement seats_left with LWT. Whatever the failure (no seat left, trip gone, database outage turned
            // into a 503), the pending slot of step 1 is released, or the passenger could never book this trip again.
            let taken;
            try {
                taken = await takeSeatsWithRetry(trip, seats);
            } catch (err) {
                await safeReleaseSlot(tripId, userId, bookingId);
                throw err;
            }

            // Step 3a: insert into bookings (LWT). Unknown timeout outcome after 3 retries leaves slot pending (no compensation).
            let bookingRow;
            try {
                bookingRow = await bookings.insertBooking({ bookingId, tripId, userId, seats, createdAt });
            } catch (err) {
                if (err instanceof AppError && err.status === 503) throw err;
                await compensateAfterSeatsTaken({
                    trip,
                    bookingId,
                    userId,
                    seats,
                    taken,
                    bookingWritten: false,
                    bookingCreatedAt: createdAt,
                });
                await withCassandra(() => {
                    throw err;
                });
            }

            // Step 3b & Step 4: write bookings_by_user and confirm bookings_by_trip
            try {
                await withCassandra(async () => {
                    await bookings.writeBookingByUser({
                        userId,
                        createdAt: bookingRow.createdAt,
                        bookingId,
                        tripId,
                        seats,
                        status: bookingRow.status,
                    });
                    const confirmed = await bookings.confirmPassengerSlot({ tripId, userId, bookingId });
                    if (!confirmed) throw new Error(`bookings_by_trip slot (${tripId}, ${userId}) could not be confirmed`);
                });
            } catch (err) {
                const alreadyConfirmed = await compensateAfterSeatsTaken({
                    trip,
                    bookingId,
                    userId,
                    seats,
                    taken,
                    bookingWritten: true,
                    bookingCreatedAt: bookingRow.createdAt,
                });
                if (!alreadyConfirmed) throw err;
            }

            await syncSideEffects("created", trip, bookingId, taken.seatsLeft, taken.version, bookingRow.createdAt);

            return {
                id: bookingId,
                tripId,
                userId,
                seats,
                status: bookingRow.status,
                createdAt: bookingRow.createdAt.toISOString(),
            };
        },

        /**
         * Lists the authenticated user's bookings (Q15), enriched with trip details read in parallel.
         * Deleted trips are returned as `trip: null`.
         * @param {{ userId: string, limit?: number, cursor?: string }} params
         */
        async listByUser({ userId, limit = 20, cursor } = {}) {
            const { items, nextCursor } = await withCassandra(() => bookings.findByUser(userId, { limit, cursor }));
            if (items.length === 0) {
                return { items: [], pagination: { limit, nextCursor: null } };
            }

            const uniqueTripIds = [...new Set(items.map((booking) => booking.tripId))];
            const tripEntries = await withCassandra(() =>
                Promise.all(uniqueTripIds.map(async (tripId) => [tripId, await bookings.findTripDetailsById(tripId)])),
            );
            const tripsById = new Map(tripEntries);

            return {
                items: items.map((booking) => ({
                    id: booking.id,
                    tripId: booking.tripId,
                    seats: booking.seats,
                    status: booking.status,
                    createdAt: booking.createdAt.toISOString(),
                    trip: tripsById.get(booking.tripId) ?? null,
                })),
                pagination: { limit, nextCursor },
            };
        },
    };
}

export const bookingService = createBookingService();
