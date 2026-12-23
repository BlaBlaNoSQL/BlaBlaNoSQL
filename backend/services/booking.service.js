import { randomUUID } from "node:crypto";
import { bookingModel } from "../models/booking.model.js";
import { tripEventModel } from "../models/tripEvent.model.js";
import { userModel } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { isUnknownOutcome, withCassandra } from "../utils/withCassandra.js";
import { writeThenPublish } from "../utils/writeThenPublish.js";

/** Tries of a write on a trip refused because it changed: seats taken here, Q8 (requetes.md, "Version du trajet"). */
export const MAX_TRIP_TRIES = 5;
/**
 * Tries to give seats back. A refusal only means that another write went first, and giving up loses the seats for
 * good (the row of the passenger is already cancelled): far more tries, with a short random pause between them.
 */
export const MAX_GIVE_BACK_TRIES = 20;
/** Sends of a lightweight transaction whose outcome stays unknown (Q13 steps 1 and 3, compensation step 1). */
export const MAX_SENDS = 3;
/** SERIAL reads of the booking once it is confirmed, before answering 201 anyway. */
export const MAX_FINAL_READS = 3;

const tooBusy = () => AppError.serviceUnavailable("Trip too busy, try again");
const randomPause = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 20));

/** Marks an error raised after a write in doubt: nothing may be undone (requetes.md, "Ne compenser que sur un échec certain"). */
const inDoubt = (err) => Object.assign(err, { inDoubt: true });

/** Runs a lightweight transaction; when its outcome is unknown, reads back what it writes instead. */
async function orReadBack(write, readBack) {
    try {
        return await write();
    } catch (err) {
        if (!isUnknownOutcome(err)) throw err;
        return readBack();
    }
}

/**
 * Booking and cancellation (docs/api/api-rest.md "Réservations", docs/bases/requetes.md Q13 and Q14, step by step).
 * Every step that must count once is a lightweight transaction in bookingModel; this service orders them, retries them
 * and undoes them, then publishes booking.created or booking.cancelled with the version of the trip.
 * @param {{ bookings?: typeof bookingModel, users?: typeof userModel, events?: typeof tripEventModel,
 *   newId?: () => string, now?: () => Date, pause?: () => Promise<void> }} [deps] Replaced in tests
 */
export function createBookingService({
    bookings = bookingModel,
    users = userModel,
    events = tripEventModel,
    newId = randomUUID,
    now = () => new Date(),
    pause = randomPause,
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

    const keyOf = ({ tripId, userId, bookingId }) => ({ tripId, userId, bookingId });

    /**
     * One lightweight transaction on trips.seats_left, read again and tried again while the trip changes.
     * @returns {Promise<{ seatsLeft: number, version: number } | null>} null when the trip is gone
     * @throws {AppError} what `refuse` throws for the current trip; 503 after `tries` refusals
     */
    async function changeSeats(tripId, seats, change, { tries, refuse = () => {}, read, wait = async () => {} }) {
        let trip = read ?? (await bookings.findTrip(tripId));
        const keys = trip;
        for (let attempt = 1; attempt <= tries; attempt++) {
            if (!trip) return null;
            refuse(trip);
            const result = await bookings[change](tripId, trip, seats);
            if (result.applied) {
                await updateCopies(tripId, keys, trip.version, result.seatsLeft);
                return { seatsLeft: result.seatsLeft, version: result.version };
            }
            trip = result.current;
            await wait();
        }
        throw tooBusy();
    }

    /**
     * Display copies of seats_left in trips_by_driver and trips_by_route_date, best effort: Q7 is the reference and
     * MongoDB is set right by the event (cassandra.md). Written only with the keys of the very version we changed: a
     * trip moved by Q8 meanwhile would otherwise get a stale copy back under its old keys.
     */
    async function updateCopies(tripId, keys, version, seatsLeft) {
        if (!keys?.originKey || keys.version !== version) return;
        try {
            await bookings.updateSeatsCopies(tripId, keys, seatsLeft);
        } catch (err) {
            console.error(`Trip ${tripId}: seats_left copies not updated:`, err);
        }
    }

    /** Q14 step 4 and compensation step 2. A failure is logged with what to restore by hand, then thrown. */
    async function giveBack(booking) {
        try {
            return await changeSeats(booking.tripId, booking.seats, "giveBackSeats", {
                tries: MAX_GIVE_BACK_TRIES,
                wait: pause,
            });
        } catch (err) {
            const what = `booking ${booking.bookingId}, trip ${booking.tripId}, ${booking.seats} seat(s)`;
            console.error(
                isUnknownOutcome(err)
                    ? `Seats may not be given back: ${what}; check seats_left before restoring them by hand:`
                    : `Seats not given back: ${what} to restore by hand:`,
                err,
            );
            throw err;
        }
    }

    /** Q13 step 2: the trip must still be planned and have the seats. */
    function refuseUnbookable(seats) {
        return (trip) => {
            if (trip.status !== "planned") throw AppError.conflict("Trip is not open for booking", "TRIP_NOT_PLANNED");
            if (trip.seatsLeft < seats) throw AppError.conflict("Not enough seats left", "NO_SEATS_LEFT");
        };
    }

    /**
     * Q13 step 1: one row per passenger and trip, taken back if a former booking was cancelled. A claim in doubt is
     * settled by reading the row: ours, go on; absent, send it again.
     */
    async function claimRow(claim) {
        const readRow = () => bookings.findSeatRow(claim.tripId, claim.userId);
        const mine = { status: "pending", bookingId: claim.bookingId };
        const isMine = (row) => row?.status === "pending" && row.bookingId === claim.bookingId;
        for (let send = 1; send <= MAX_SENDS; send++) {
            let row = await orReadBack(async () => {
                const { applied, row: existing } = await bookings.claimSeatRow(claim);
                return applied ? mine : existing;
            }, readRow);
            if (row?.status === "cancelled") {
                row = await orReadBack(async () => ((await bookings.reclaimSeatRow(claim)) ? mine : readRow()), readRow);
                // Still cancelled: the reclaim in doubt was not applied, send it again
                if (row?.status === "cancelled") continue;
            }
            if (isMine(row)) return;
            if (row) throw AppError.conflict("You already booked this trip", "ALREADY_BOOKED");
        }
        throw AppError.serviceUnavailable();
    }

    /**
     * Q13 step 3: the booking row, sent again while its outcome stays unknown, then the list of the passenger. Once a
     * send is in doubt, any later error is in doubt too: the row may be written, nothing may be undone.
     * @returns {Promise<import("../models/booking.model.js").Booking>} the row as Cassandra holds it
     */
    async function writeBooking(booking, state) {
        let doubt = false;
        try {
            for (let send = 1; send <= MAX_SENDS; send++) {
                let stored = null;
                try {
                    if (await bookings.insertBooking(booking)) stored = { ...booking, status: "confirmed" };
                } catch (err) {
                    if (!isUnknownOutcome(err)) throw err;
                    doubt = true;
                }
                stored ??= await bookings.findBooking(booking.bookingId, { serial: true });
                if (stored) {
                    doubt = false; // settled: the row is written, a later failure may be undone
                    state.written = true;
                    await bookings.writeUserBooking(stored);
                    return stored;
                }
            }
        } catch (err) {
            throw doubt ? inDoubt(err) : err;
        }
        // Still in doubt: a timed-out transaction may yet be committed, so the row of step 1 stays pending
        // ("Limites connues" in requetes.md)
        throw inDoubt(AppError.serviceUnavailable());
    }

    /**
     * Compensation step 1: pending → cancelled for this booking, sent again while its outcome stays unknown.
     * @returns {Promise<boolean | "confirmed">} true: released by us; false: nothing to release; "confirmed": step 4 passed
     */
    async function releaseRow(key) {
        for (let send = 1; send <= MAX_SENDS; send++) {
            let answer;
            try {
                answer = await bookings.setSeatRowStatus(key, "pending", "cancelled");
            } catch (err) {
                if (!isUnknownOutcome(err)) throw err;
            }
            if (answer) {
                if (answer.applied) return true;
                // Refused: a cancelled row was released by someone else, it is not ours to give back
                const { row } = answer;
                return row?.status === "confirmed" && row.bookingId === key.bookingId ? "confirmed" : false;
            }
            // In doubt: our booking id on a cancelled row means our transaction went through
            const row = await bookings.findSeatRow(key.tripId, key.userId);
            if (row?.bookingId !== key.bookingId) return false;
            if (row.status === "cancelled") return true;
            if (row.status === "confirmed") return "confirmed";
        }
        throw AppError.serviceUnavailable();
    }

    /**
     * Undoes a booking whose step 3 or 4 failed, in the order of Q14.
     * @returns {Promise<boolean>} true when step 4 went through after all: the booking is made, nothing is undone
     */
    async function undo(booking, written) {
        const released = await releaseRow(keyOf(booking));
        if (released === "confirmed") return true;
        let giveBackError;
        if (released) {
            try {
                const trip = await giveBack(booking);
                if (trip) await publish("booking.cancelled", booking.bookingId, { tripId: booking.tripId, ...trip });
            } catch (err) {
                giveBackError = err; // already logged; step 3 still runs so the booking is not left confirmed
            }
        }
        if (written && (await bookings.cancelBooking(booking.bookingId))) {
            await bookings.writeUserBooking({ ...booking, status: "cancelled" });
        }
        if (giveBackError) throw giveBackError;
        return false;
    }

    /** Q13 steps 3 and 4, up to the confirmation of the row. */
    async function confirm(booking, state) {
        await writeBooking(booking, state);
        const { applied, row } = await bookings.setSeatRowStatus(keyOf(booking), "pending", "confirmed");
        if (!applied && !(row?.status === "confirmed" && row.bookingId === booking.bookingId)) {
            throw new Error(`Row of booking ${booking.bookingId} is no longer pending`);
        }
    }

    /**
     * Q14 steps 3 to 5, once the booking row is cancelled. Step 3 alone decides whether seats are given back.
     * @param {import("../models/booking.model.js").Booking} booking
     */
    async function finishCancellation(booking) {
        let released;
        try {
            ({ applied: released } = await bookings.setSeatRowStatus(keyOf(booking), "confirmed", "cancelled"));
        } catch (err) {
            // In doubt, a SERIAL read cannot tell our cancellation from a concurrent one ("Limites connues")
            if (isUnknownOutcome(err)) {
                console.error(
                    `Booking ${booking.bookingId}: row release in doubt, seats of trip ${booking.tripId} may be lost:`,
                    err,
                );
            }
            throw err;
        }
        let trip;
        try {
            trip = released ? await giveBack(booking) : await readTrip(booking.tripId);
        } finally {
            // Even when the seats could not be given back (already logged): bookings already says cancelled, and the
            // list of the passenger must not show the booking as active
            await bookings.writeUserBooking({ ...booking, status: "cancelled" });
        }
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

    /** Q13 step 2. A certain failure releases the row; a timeout may have taken the seats, the row then stays pending. */
    async function takeSeats(booking, trip) {
        try {
            const taken = await changeSeats(booking.tripId, booking.seats, "takeSeats", {
                tries: MAX_TRIP_TRIES,
                refuse: refuseUnbookable(booking.seats),
                read: trip,
            });
            if (!taken) throw AppError.conflict("Trip is not open for booking", "TRIP_NOT_PLANNED");
            return taken;
        } catch (err) {
            if (!isUnknownOutcome(err)) {
                await releaseRow(keyOf(booking)).catch((releaseErr) =>
                    console.error(`Booking ${booking.bookingId}: row left pending after step 2:`, releaseErr),
                );
            }
            throw err;
        }
    }

    /**
     * The SERIAL read that follows step 4, tried again on a failure. Still failing: the booking is confirmed, so 201.
     * A cancellation still running finds a confirmed row in Q14 and gives the seats back itself; one already ended
     * (its step 3 refused on a pending row) is not seen: logged to check by hand ("Limites connues" in requetes.md).
     */
    async function readConfirmed({ bookingId, tripId }) {
        for (let read = 1; read <= MAX_FINAL_READS; read++) {
            try {
                return await bookings.findBooking(bookingId, { serial: true });
            } catch (err) {
                if (read === MAX_FINAL_READS) {
                    console.error(
                        `Booking ${bookingId}, trip ${tripId}: SERIAL read failed, answering 201; check that it was not cancelled meanwhile:`,
                        err,
                    );
                }
            }
        }
        return null;
    }

    /** Q13 once the trip is checked: steps 1 to 4, the compensation if step 3 or 4 fails, then the SERIAL read. */
    async function book(booking, trip, names) {
        await claimRow({ ...booking, ...names });
        const taken = await takeSeats(booking, trip);

        const state = { written: false };
        try {
            await confirm(booking, state);
        } catch (err) {
            // Compensate only a certain failure (requetes.md, step 3); undo tells whether step 4 passed after all
            if (err.inDoubt || !(await undo(booking, state.written))) throw err;
        }
        const stored = await readConfirmed(booking);
        if (stored?.status === "cancelled") {
            await finishCancellation({ ...booking, status: "cancelled" });
            throw AppError.conflict("The booking was cancelled while it was being made", "BOOKING_CANCELLED");
        }
        await publish("booking.created", booking.bookingId, { tripId: booking.tripId, ...taken });
    }

    return {
        /**
         * POST /trips/:id/bookings (Q13).
         * @param {{ tripId: string, userId: string, seats?: number }} request Already validated: ids are uuids (any
         *   case), seats an integer ≥ 1. The names written in bookings_by_trip come from the profile of the passenger
         * @returns {Promise<{ id: string, tripId: string, userId: string, seats: number, status: "confirmed", createdAt: Date }>}
         * @throws {AppError} 404 TRIP_NOT_FOUND or USER_NOT_FOUND, 403 on one's own trip, 409 ALREADY_BOOKED,
         *   NO_SEATS_LEFT, TRIP_NOT_PLANNED or BOOKING_CANCELLED (cancelled by the passenger while it was being made),
         *   503 when Cassandra is down or the trip too busy
         */
        async book({ tripId, userId, seats = 1 }) {
            return withCassandra(async () => {
                // Lowercase, as the driver writes ids: events and copies key on them
                const booking = { tripId: tripId.toLowerCase(), userId: userId.toLowerCase(), seats };
                const trip = await bookings.findTrip(booking.tripId);
                if (!trip) throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
                if (trip.driverId === booking.userId) throw AppError.forbidden("You cannot book your own trip");
                refuseUnbookable(seats)(trip);
                const user = await users.findById(booking.userId);
                if (!user) throw AppError.notFound("User not found", "USER_NOT_FOUND");
                const { firstName, lastName } = user;

                Object.assign(booking, { bookingId: newId(), createdAt: now() });
                await book(booking, trip, { firstName, lastName });
                const { bookingId, createdAt } = booking;
                return { id: bookingId, tripId: booking.tripId, userId: booking.userId, seats, status: "confirmed", createdAt };
            });
        },

        /**
         * DELETE /bookings/:id (Q14). Idempotent: an already cancelled booking ends its cancellation and returns.
         * @param {{ bookingId: string, userId: string }} request Already validated: ids are uuids (any case)
         * @throws {AppError} 404 BOOKING_NOT_FOUND, 403 when the booking belongs to someone else, 503
         */
        async cancel({ bookingId, userId }) {
            return withCassandra(async () => {
                const booking = await bookings.findBooking(bookingId.toLowerCase());
                if (!booking) throw AppError.notFound("Booking not found", "BOOKING_NOT_FOUND");
                if (booking.userId !== userId.toLowerCase()) throw AppError.forbidden("This booking is not yours");
                // Not applied (already cancelled): go on, to end a cancellation cut by an API stop
                await bookings.cancelBooking(booking.bookingId);
                await finishCancellation(booking);
            });
        },

        /**
         * GET /users/me/bookings (Q15), each booking with the details of its trip (null once the trip is deleted).
         * @param {{ userId: string, limit?: number, cursor?: string }} request Already validated
         */
        async listByUser({ userId, limit = 20, cursor } = {}) {
            return withCassandra(async () => {
                const { items, nextCursor } = await bookings.findByUser(userId, { limit, cursor });
                const tripIds = [...new Set(items.map((booking) => booking.tripId))];
                const trips = new Map(
                    await Promise.all(tripIds.map(async (id) => [id, await bookings.findTripDetailsById(id)])),
                );
                return {
                    items: items.map((booking) => ({
                        id: booking.id,
                        tripId: booking.tripId,
                        seats: booking.seats,
                        status: booking.status,
                        createdAt: booking.createdAt.toISOString(),
                        trip: trips.get(booking.tripId) ?? null,
                    })),
                    pagination: { limit, nextCursor: items.length === 0 ? null : nextCursor },
                };
            });
        },
    };
}

export const bookingService = createBookingService();
