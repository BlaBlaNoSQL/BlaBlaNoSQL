import { randomUUID } from "node:crypto";
import { bookingModel, isUnknownOutcome } from "../models/booking.model.js";
import { tripEventModel } from "../models/tripEvent.model.js";
import { AppError, ErrorCodes } from "../utils/AppError.js";
import { withCassandra } from "../utils/withCassandra.js";
import { writeThenPublish } from "../utils/writeThenPublish.js";

/** Tries of a lightweight transaction on trips refused because the trip changed (docs/bases/requetes.md, "Version"). */
export const MAX_TRIP_TRIES = 5;
/** Sends of the booking row when the outcome stays unknown (Q13 step 3). */
export const MAX_BOOKING_SENDS = 3;
/** Sends of the compensation of Q13 step 1 when the outcome stays unknown. */
const MAX_UNDO_SENDS = 3;

const tooBusy = () => AppError.serviceUnavailable("Trip too busy, try again");

/**
 * Booking and cancellation (docs/api/api-rest.md "Réservations", docs/bases/requetes.md Q13 and Q14, step by step).
 * Every step that must count once is a lightweight transaction in bookingModel; this service orders them, retries them
 * and undoes them, then publishes booking.created or booking.cancelled with the version of the trip.
 * @param {{ bookings?: typeof bookingModel, events?: typeof tripEventModel, newId?: () => string, now?: () => Date }} [deps]
 *   Replaced in tests
 */
export function createBookingService({
    bookings = bookingModel,
    events = tripEventModel,
    newId = randomUUID,
    now = () => new Date(),
} = {}) {
    /** Publishes once the writes are done: writeThenPublish bounds the publication and only logs a Redis failure. */
    const publish = (type, bookingId, trip) =>
        writeThenPublish(
            type,
            async () => trip,
            (t) => ({
                type,
                id: bookingId,
                occurredAt: now(),
                payload: { tripId: t.tripId, seatsLeft: t.seatsLeft, version: t.version },
            }),
            { events },
        );

    /**
     * One lightweight transaction on trips.seats_left, read again and tried again while the trip changes.
     * @returns {Promise<{ seatsLeft: number, version: number } | null>} null when the trip is gone
     * @throws {AppError} what `refuse` throws for the current trip; 503 after MAX_TRIP_TRIES refusals
     */
    async function changeSeats(tripId, seats, change, refuse = () => {}, read) {
        let trip = read ?? (await bookings.findTrip(tripId));
        for (let attempt = 1; attempt <= MAX_TRIP_TRIES; attempt++) {
            if (!trip) return null;
            refuse(trip);
            const result = await bookings[change](tripId, trip, seats);
            if (result.applied) return { seatsLeft: result.seatsLeft, version: result.version };
            trip = result.current;
        }
        throw tooBusy();
    }

    /** Q13 step 2: the trip must still be planned and have the seats. */
    function refuseUnbookable(seats) {
        return (trip) => {
            if (trip.status !== "planned") throw AppError.conflict("Trip is not open for booking", ErrorCodes.CONFLICT);
            if (trip.seatsLeft < seats) throw AppError.conflict("Not enough seats left", "NO_SEATS_LEFT");
        };
    }

    /** Q13 step 1: one row per passenger and trip, taken back if a former booking was cancelled. */
    async function claimRow(claim) {
        const { applied, row } = await bookings.claimSeatRow(claim);
        if (applied) return;
        if (row?.status === "cancelled" && (await bookings.reclaimSeatRow(claim))) return;
        throw AppError.conflict("You already booked this trip", "ALREADY_BOOKED");
    }

    /**
     * Q13 step 3: the booking row, sent again while its outcome stays unknown, then the list of the passenger.
     * @returns {Promise<import("../models/booking.model.js").Booking>} the row as Cassandra holds it
     */
    async function writeBooking(booking, state) {
        for (let send = 1; send <= MAX_BOOKING_SENDS; send++) {
            let stored = null;
            try {
                if (await bookings.insertBooking(booking)) stored = { ...booking, status: "confirmed" };
            } catch (err) {
                if (!isUnknownOutcome(err)) throw err;
            }
            stored ??= await bookings.findBooking(booking.bookingId, { serial: true });
            if (stored) {
                state.written = true;
                await bookings.writeUserBooking(stored);
                return stored;
            }
        }
        // Still in doubt: a timed-out transaction may yet be committed, so nothing is undone and the row of step 1
        // stays pending ("Limites connues" in requetes.md)
        throw Object.assign(AppError.serviceUnavailable(), { inDoubt: true });
    }

    /**
     * Undoes a booking whose step 3 or 4 failed, in the order of Q14.
     * @returns {Promise<boolean>} true when step 4 went through after all: the booking is made, nothing is undone
     */
    async function undo(booking, written) {
        const key = { tripId: booking.tripId, userId: booking.userId, bookingId: booking.bookingId };
        const released = await releaseRow(key);
        if (released === "confirmed") return true;
        if (released) {
            const trip = await changeSeats(booking.tripId, booking.seats, "giveBackSeats");
            if (trip) await publish("booking.cancelled", booking.bookingId, { tripId: booking.tripId, ...trip });
        }
        if (written && (await bookings.cancelBooking(booking.bookingId))) {
            await bookings.writeUserBooking({ ...booking, status: "cancelled" });
        }
        return false;
    }

    /**
     * Compensation step 1: pending → cancelled for this booking, sent again while its outcome stays unknown.
     * @returns {Promise<boolean | "confirmed">} true: released by us; false: nothing to release; "confirmed": step 4 passed
     */
    async function releaseRow(key) {
        for (let send = 1; send <= MAX_UNDO_SENDS; send++) {
            try {
                const { applied, row } = await bookings.setSeatRowStatus(key, "pending", "cancelled");
                if (applied) return true;
                return row?.status === "confirmed" && row.bookingId === key.bookingId ? "confirmed" : false;
            } catch (err) {
                if (!isUnknownOutcome(err)) throw err;
            }
            const row = await bookings.findSeatRow(key.tripId, key.userId);
            if (row?.bookingId !== key.bookingId) return false;
            if (row.status === "cancelled") return true;
            if (row.status === "confirmed") return "confirmed";
        }
        throw AppError.serviceUnavailable();
    }

    /** Q13 steps 3 and 4. @returns {Promise<"confirmed" | "cancelled">} cancelled: the passenger cancelled meanwhile */
    async function confirm(booking, state) {
        await writeBooking(booking, state);
        const key = { tripId: booking.tripId, userId: booking.userId, bookingId: booking.bookingId };
        const { applied, row } = await bookings.setSeatRowStatus(key, "pending", "confirmed");
        if (!applied && !(row?.status === "confirmed" && row.bookingId === booking.bookingId)) {
            throw new Error(`Row of booking ${booking.bookingId} is no longer pending`);
        }
        const stored = await bookings.findBooking(booking.bookingId, { serial: true });
        return stored?.status === "cancelled" ? "cancelled" : "confirmed";
    }

    /**
     * Q14 steps 3 to 5, once the booking row is cancelled.
     * @param {import("../models/booking.model.js").Booking} booking
     */
    async function finishCancellation(booking) {
        const key = { tripId: booking.tripId, userId: booking.userId, bookingId: booking.bookingId };
        const { applied: released } = await bookings.setSeatRowStatus(key, "confirmed", "cancelled");
        const trip = released
            ? await changeSeats(booking.tripId, booking.seats, "giveBackSeats")
            : await readTrip(booking.tripId);
        await bookings.writeUserBooking({ ...booking, status: "cancelled" });
        // Trip gone: no event, trip.deleted already removed the copy (requetes.md, "Événements quand aucune version…")
        if (trip) await publish("booking.cancelled", booking.bookingId, { tripId: booking.tripId, ...trip });
    }

    /**
     * No write on trips: the event carries the version and seats_left read in SERIAL. A trip written before the version
     * column has none to carry: no event, its copy is set right by the reindex script (issue #19).
     */
    async function readTrip(tripId) {
        const trip = await bookings.findTrip(tripId);
        return trip?.version ? { seatsLeft: trip.seatsLeft, version: trip.version } : null;
    }

    /** Q13 once the trip is checked: steps 1 to 4, and the compensation if step 3 or 4 fails. */
    async function book(booking, trip, names) {
        await claimRow({ ...booking, ...names });
        let taken;
        try {
            taken = await changeSeats(booking.tripId, booking.seats, "takeSeats", refuseUnbookable(booking.seats), trip);
            if (!taken) throw AppError.conflict("Trip is not open for booking", ErrorCodes.CONFLICT);
        } catch (err) {
            // Only on a certain refusal (409, or 503 after MAX_TRIP_TRIES refusals): a Cassandra timeout may have taken
            // the seats, the row then stays pending (requetes.md, "Limites connues")
            if (err instanceof AppError) await releaseRow(booking);
            throw err;
        }

        const state = { written: false };
        let outcome;
        try {
            outcome = await confirm(booking, state);
        } catch (err) {
            // Compensate only a certain failure (requetes.md, step 3)
            if (err.inDoubt || !(await undo(booking, state.written))) throw err;
            outcome = "confirmed";
        }
        if (outcome === "cancelled") {
            await finishCancellation({ ...booking, status: "cancelled" });
            return { ...booking, status: "cancelled" };
        }
        await publish("booking.created", booking.bookingId, { tripId: booking.tripId, ...taken });
        return { ...booking, status: "confirmed" };
    }

    return {
        /**
         * POST /trips/:id/bookings (Q13).
         * @param {{ tripId: string, userId: string, firstName: string, lastName: string, seats?: number }} request
         *   Already validated: ids are uuids, seats an integer ≥ 1; the names come from the profile of the passenger
         * @returns {Promise<{ id: string, tripId: string, userId: string, seats: number, status: string, createdAt: Date }>}
         * @throws {AppError} 404 TRIP_NOT_FOUND, 403 on one's own trip, 409 ALREADY_BOOKED, NO_SEATS_LEFT or CONFLICT
         *   (trip no longer planned), 503 when Cassandra is down or the trip too busy
         */
        async book({ tripId, userId, firstName, lastName, seats = 1 }) {
            return withCassandra(async () => {
                const trip = await bookings.findTrip(tripId);
                if (!trip) throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
                if (trip.driverId === userId) throw AppError.forbidden("You cannot book your own trip");
                refuseUnbookable(seats)(trip);

                const booking = { bookingId: newId(), tripId, userId, seats, createdAt: now() };
                const { bookingId, status, createdAt } = await book(booking, trip, { firstName, lastName });
                return { id: bookingId, tripId, userId, seats, status, createdAt };
            });
        },

        /**
         * DELETE /bookings/:id (Q14). Idempotent: an already cancelled booking ends its cancellation and returns.
         * @param {{ bookingId: string, userId: string }} request Already validated: ids are uuids
         * @throws {AppError} 404 BOOKING_NOT_FOUND, 403 when the booking belongs to someone else, 503
         */
        async cancel({ bookingId, userId }) {
            return withCassandra(async () => {
                const booking = await bookings.findBooking(bookingId);
                if (!booking) throw AppError.notFound("Booking not found", "BOOKING_NOT_FOUND");
                if (booking.userId !== userId) throw AppError.forbidden("This booking is not yours");
                // Not applied (already cancelled): go on, to end a cancellation cut by an API stop
                await bookings.cancelBooking(bookingId);
                await finishCancellation(booking);
            });
        },
    };
}

export const bookingService = createBookingService();
