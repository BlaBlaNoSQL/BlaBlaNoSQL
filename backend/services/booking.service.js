import crypto from "node:crypto";
import { bookingModel } from "../models/booking.model.js";
import { userModel } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { withCassandra } from "../utils/withCassandra.js";

const MAX_SEAT_RETRIES = 3;

/**
 * Business logic for trip bookings (Q13 in docs/bases/requetes.md).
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
    async function safeReleaseSlot(tripId, userId) {
        try {
            await bookings.releasePassengerSlot({ tripId, userId });
        } catch (err) {
            // Deliberate exception: preserve the original booking error instead of masking it with cleanup failure
            console.error(`Cassandra: failed to release pending slot (${tripId}, ${userId}): ${err.message}`);
        }
    }

    async function safeRestoreSeats(tripId, expectedSeatsLeft, seats) {
        try {
            await bookings.restoreTripSeats({ tripId, expectedSeatsLeft, seats });
        } catch (err) {
            console.error(`Cassandra: failed to restore ${seats} seat(s) on trip ${tripId}: ${err.message}`);
        }
    }

    async function takeSeatsWithRetry(trip, userId, seats) {
        let expectedSeatsLeft = trip.seatsLeft;

        for (let attempt = 0; attempt < MAX_SEAT_RETRIES; attempt += 1) {
            const result = await withCassandra(() =>
                bookings.decrementTripSeats({ tripId: trip.tripId, expectedSeatsLeft, seats }),
            );
            if (result.applied) return result.seatsLeft;

            if (result.currentStatus === null) {
                await safeReleaseSlot(trip.tripId, userId);
                throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
            }
            if (result.currentStatus !== "planned") {
                await safeReleaseSlot(trip.tripId, userId);
                throw AppError.conflict("Trip is not open for booking", "TRIP_NOT_PLANNED");
            }
            if (result.currentSeatsLeft < seats) {
                await safeReleaseSlot(trip.tripId, userId);
                throw AppError.conflict("Not enough seats left", "NO_SEATS_LEFT");
            }
            expectedSeatsLeft = result.currentSeatsLeft;
        }

        await safeReleaseSlot(trip.tripId, userId);
        throw AppError.conflict("Could not reserve seats due to concurrent bookings");
    }

    async function syncSideEffects(trip, bookingId, seatsLeft, createdAt) {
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
            await bookings.publishBookingCreated({
                bookingId,
                tripId: trip.tripId,
                seatsLeft,
                occurredAt: createdAt,
            });
        } catch (err) {
            console.error(`Redis: failed to publish booking.created for booking ${bookingId}: ${err.message}`);
        }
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

            // Step 2: decrement seats_left with LWT (compensates step 1 on refusal)
            let newSeatsLeft;
            try {
                newSeatsLeft = await takeSeatsWithRetry(trip, userId, seats);
            } catch (err) {
                if (!(err instanceof AppError)) await safeReleaseSlot(tripId, userId);
                throw err;
            }

            // Steps 3 & 4: persist booking tables and confirm slot (compensates steps 1 & 2 on failure)
            try {
                await withCassandra(async () => {
                    await bookings.writeBookingTables({ bookingId, tripId, userId, seats, createdAt });
                    const confirmed = await bookings.confirmPassengerSlot({ tripId, userId });
                    if (!confirmed) throw new Error(`bookings_by_trip slot (${tripId}, ${userId}) could not be confirmed`);
                });
            } catch (err) {
                await safeRestoreSeats(tripId, newSeatsLeft, seats);
                await safeReleaseSlot(tripId, userId);
                throw err;
            }

            await syncSideEffects(trip, bookingId, newSeatsLeft, createdAt);

            return {
                id: bookingId,
                tripId,
                userId,
                seats,
                status: "confirmed",
                createdAt: createdAt.toISOString(),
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
