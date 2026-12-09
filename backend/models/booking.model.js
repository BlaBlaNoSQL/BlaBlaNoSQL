import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { isUuid } from "../utils/isUuid.js";

const { consistencies, responseErrorCodes, Uuid } = cassandra.types;

/** Plain reads and writes, and the commit of lightweight transactions (docs/bases/cassandra.md, "Cohérence"). */
const READ = { prepare: true, consistency: consistencies.localQuorum };
const WRITE = READ;
/** Lightweight transactions (docs/bases/requetes.md Q13, Q14: SERIAL + LOCAL_QUORUM). */
const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };
/** Read that settles a lightweight transaction left in doubt by a timeout, or reads the latest committed state. */
const SERIAL_READ = { prepare: true, consistency: consistencies.serial };

const SELECT_TRIP = "SELECT driver_id, seats_left, status, version FROM trips WHERE trip_id = ?";
const TAKE_SEATS =
    "UPDATE trips SET seats_left = ?, version = ? WHERE trip_id = ? IF seats_left = ? AND status = 'planned' AND version = ?";
const GIVE_BACK_SEATS = "UPDATE trips SET seats_left = ?, version = ? WHERE trip_id = ? IF seats_left = ? AND version = ?";

const CLAIM_ROW =
    "INSERT INTO bookings_by_trip (trip_id, user_id, booking_id, first_name, last_name, seats, status, created_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, 'pending', ?) IF NOT EXISTS";
const RECLAIM_ROW =
    "UPDATE bookings_by_trip SET status = 'pending', booking_id = ?, seats = ?, first_name = ?, last_name = ?, " +
    "created_at = ? WHERE trip_id = ? AND user_id = ? IF status = 'cancelled'";
const SET_ROW_STATUS =
    "UPDATE bookings_by_trip SET status = ? WHERE trip_id = ? AND user_id = ? IF status = ? AND booking_id = ?";
const SELECT_ROW = "SELECT status, booking_id FROM bookings_by_trip WHERE trip_id = ? AND user_id = ?";

const INSERT_BOOKING =
    "INSERT INTO bookings (booking_id, trip_id, user_id, seats, status, created_at) " +
    "VALUES (?, ?, ?, ?, 'confirmed', ?) IF NOT EXISTS";
const SELECT_BOOKING = "SELECT booking_id, trip_id, user_id, seats, status, created_at FROM bookings WHERE booking_id = ?";
const CANCEL_BOOKING = "UPDATE bookings SET status = 'cancelled' WHERE booking_id = ? IF status = 'confirmed'";
const WRITE_USER_BOOKING =
    "INSERT INTO bookings_by_user (user_id, created_at, booking_id, trip_id, seats, status) VALUES (?, ?, ?, ?, ?, ?)";

/**
 * @typedef {{ driverId: string, seatsLeft: number, status: string, version: number | null }} TripSeats
 *   version is null for a trip written before the column: the condition must then get null, never 0
 * @typedef {{ bookingId: string, tripId: string, userId: string, seats: number, status: string, createdAt: Date }} Booking
 * @typedef {{ status: string, bookingId: string }} SeatRow The row of a passenger in bookings_by_trip
 */

/** Every id must be a uuid, checked by the caller: anything else is a bug, reported before any read or write. */
function uuid(value, name) {
    if (!isUuid(value)) throw new Error(`bookingModel expects ${name} to be a uuid`);
    return Uuid.fromString(value);
}

const toTripSeats = (row) => ({
    driverId: row.driver_id.toString(),
    seatsLeft: row.seats_left,
    status: row.status,
    version: row.version ?? null,
});

const toBooking = (row) => ({
    bookingId: row.booking_id.toString(),
    tripId: row.trip_id.toString(),
    userId: row.user_id.toString(),
    seats: row.seats,
    status: row.status,
    createdAt: row.created_at,
});

const toSeatRow = (row) => ({ status: row.status, bookingId: row.booking_id?.toString() ?? null });

/**
 * Answer of a refused transaction on trips: the current values, or null when the row does not exist (no seats_left
 * in the answer; never read absence on version, which is null on an old trip that exists).
 */
const currentTrip = (row) =>
    row.seats_left === undefined || row.seats_left === null
        ? null
        : { seatsLeft: row.seats_left, status: row.status, version: row.version ?? null };

/** A write timeout or a client timeout leaves a lightweight transaction in doubt: it may have been applied. */
export function isUnknownOutcome(err) {
    return (
        err instanceof cassandra.errors.OperationTimedOutError ||
        (err instanceof cassandra.errors.ResponseError && err.code === responseErrorCodes.writeTimeout)
    );
}

/**
 * Bookings in Cassandra: one method per statement of Q13 (book) and Q14 (cancel), docs/bases/requetes.md "Réserver et
 * annuler, étape par étape". The order of the steps, the retries and the compensations belong to booking.service.js.
 * Cassandra errors propagate unchanged (the service turns an outage into 503 with withCassandra).
 * @param {() => import("cassandra-driver").Client | undefined} getClient Read at call time
 */
export function createBookingModel(getClient) {
    const execute = (query, params, options) => getClient().execute(query, params, options);

    return {
        /**
         * The trip as the booking steps need it, read in SERIAL so that it sees every committed transaction.
         * @param {string} tripId
         * @returns {Promise<TripSeats | null>}
         */
        async findTrip(tripId) {
            const row = (await execute(SELECT_TRIP, [uuid(tripId, "tripId")], SERIAL_READ)).first();
            return row ? toTripSeats(row) : null;
        },

        /**
         * Q13 step 2: takes `seats` seats if nothing changed since `trip` was read and the trip is still planned.
         * @param {string} tripId
         * @param {{ seatsLeft: number, version: number | null }} read Values read, put in the condition as they are
         * @param {number} seats
         * @returns {Promise<{ applied: boolean, seatsLeft: number, version: number, current: { seatsLeft: number, status: string, version: number | null } | null }>}
         *   applied: seatsLeft and version written; refused: `current` holds the values now, or null if the trip is gone
         */
        async takeSeats(tripId, read, seats) {
            return changeSeats(TAKE_SEATS, tripId, read, read.seatsLeft - seats);
        },

        /**
         * Q14 step 4 and the compensation of Q13: gives `seats` seats back, without condition on the status.
         * @param {string} tripId
         * @param {{ seatsLeft: number, version: number | null }} read
         * @param {number} seats
         * @returns {Promise<{ applied: boolean, seatsLeft: number, version: number, current: object | null }>} See takeSeats
         */
        async giveBackSeats(tripId, read, seats) {
            return changeSeats(GIVE_BACK_SEATS, tripId, read, read.seatsLeft + seats);
        },

        /**
         * Q13 step 1: claims the row of the passenger, 'pending', once per passenger and trip.
         * @param {{ tripId: string, userId: string, bookingId: string, firstName: string, lastName: string, seats: number, createdAt: Date }} claim
         * @returns {Promise<{ applied: boolean, row: SeatRow | null }>} refused: the row that is already there
         */
        async claimSeatRow({ tripId, userId, bookingId, firstName, lastName, seats, createdAt }) {
            const result = await execute(
                CLAIM_ROW,
                [
                    uuid(tripId, "tripId"),
                    uuid(userId, "userId"),
                    uuid(bookingId, "bookingId"),
                    firstName,
                    lastName,
                    seats,
                    createdAt,
                ],
                LWT,
            );
            const applied = result.wasApplied();
            return { applied, row: applied ? null : toSeatRow(result.first()) };
        },

        /**
         * Q13 step 1, second try: takes back a 'cancelled' row for a new booking.
         * @param {{ tripId: string, userId: string, bookingId: string, firstName: string, lastName: string, seats: number, createdAt: Date }} claim
         * @returns {Promise<boolean>} applied
         */
        async reclaimSeatRow({ tripId, userId, bookingId, firstName, lastName, seats, createdAt }) {
            const result = await execute(
                RECLAIM_ROW,
                [
                    uuid(bookingId, "bookingId"),
                    seats,
                    firstName,
                    lastName,
                    createdAt,
                    uuid(tripId, "tripId"),
                    uuid(userId, "userId"),
                ],
                LWT,
            );
            return result.wasApplied();
        },

        /**
         * Moves the row of a passenger from one status to another, for this booking only (Q13 steps 2 and 4, its
         * compensation, Q14 step 3).
         * @param {{ tripId: string, userId: string, bookingId: string }} key
         * @param {"pending" | "confirmed"} from
         * @param {"confirmed" | "cancelled"} to
         * @returns {Promise<{ applied: boolean, row: SeatRow | null }>} refused: the row as it is (null if absent)
         */
        async setSeatRowStatus({ tripId, userId, bookingId }, from, to) {
            const result = await execute(
                SET_ROW_STATUS,
                [to, uuid(tripId, "tripId"), uuid(userId, "userId"), from, uuid(bookingId, "bookingId")],
                LWT,
            );
            const applied = result.wasApplied();
            const row = result.first();
            return { applied, row: applied || row?.status == null ? null : toSeatRow(row) };
        },

        /**
         * The row of a passenger in SERIAL: settles a transaction on it left in doubt.
         * @param {string} tripId
         * @param {string} userId
         * @returns {Promise<SeatRow | null>}
         */
        async findSeatRow(tripId, userId) {
            const row = (await execute(SELECT_ROW, [uuid(tripId, "tripId"), uuid(userId, "userId")], SERIAL_READ)).first();
            return row ? toSeatRow(row) : null;
        },

        /**
         * Q13 step 3: writes the booking, 'confirmed', as a lightweight transaction (Q14 changes its status too).
         * @param {{ bookingId: string, tripId: string, userId: string, seats: number, createdAt: Date }} booking
         * @returns {Promise<boolean>} applied (false: a row with this id exists already)
         */
        async insertBooking({ bookingId, tripId, userId, seats, createdAt }) {
            const result = await execute(
                INSERT_BOOKING,
                [uuid(bookingId, "bookingId"), uuid(tripId, "tripId"), uuid(userId, "userId"), seats, createdAt],
                LWT,
            );
            return result.wasApplied();
        },

        /**
         * Q14 step 1, and the reads of Q13 that settle a doubt.
         * @param {string} bookingId
         * @param {{ serial?: boolean }} [options] serial: see every committed transaction (after a timeout, step 4)
         * @returns {Promise<Booking | null>}
         */
        async findBooking(bookingId, { serial = false } = {}) {
            const result = await execute(SELECT_BOOKING, [uuid(bookingId, "bookingId")], serial ? SERIAL_READ : READ);
            const row = result.first();
            return row ? toBooking(row) : null;
        },

        /**
         * Q14 step 2 and the compensation of Q13: cancels a confirmed booking.
         * @param {string} bookingId
         * @returns {Promise<boolean>} applied (false: already cancelled, or absent)
         */
        async cancelBooking(bookingId) {
            return (await execute(CANCEL_BOOKING, [uuid(bookingId, "bookingId")], LWT)).wasApplied();
        },

        /**
         * Q13 step 3 and Q14 step 5: the booking in the list of the passenger. A plain write, idempotent.
         * @param {Booking} booking
         */
        async writeUserBooking({ userId, createdAt, bookingId, tripId, seats, status }) {
            await execute(
                WRITE_USER_BOOKING,
                [uuid(userId, "userId"), createdAt, uuid(bookingId, "bookingId"), uuid(tripId, "tripId"), seats, status],
                WRITE,
            );
        },
    };

    /** One lightweight transaction on trips.seats_left that raises the version (docs/bases/requetes.md, "Version"). */
    async function changeSeats(query, tripId, read, seatsLeft) {
        const version = (read.version ?? 0) + 1;
        const result = await execute(query, [seatsLeft, version, uuid(tripId, "tripId"), read.seatsLeft, read.version], LWT);
        const applied = result.wasApplied();
        return { applied, seatsLeft, version, current: applied ? null : currentTrip(result.first()) };
    }
}

export const bookingModel = createBookingModel(() => cassandraClient);
