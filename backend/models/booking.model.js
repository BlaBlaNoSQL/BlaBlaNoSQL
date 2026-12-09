import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { redisClient } from "../config/redis.js";
import { AppError } from "../utils/AppError.js";

const { consistencies, responseErrorCodes, LocalDate, Uuid } = cassandra.types;

/** Plain reads and writes (docs/bases/cassandra.md, "Trajets et réservations"). */
const READ = { prepare: true, consistency: consistencies.localQuorum };
const WRITE = { prepare: true, consistency: consistencies.localQuorum };
/** Lightweight transactions: SERIAL, as for accounts. */
const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };
/** Read that settles a lightweight transaction left in doubt by a timeout. */
const SERIAL_READ = { prepare: true, consistency: consistencies.serial };

const MAX_INSERT_BOOKING_ATTEMPTS = 3;

const SELECT_TRIP =
    "SELECT trip_id, driver_id, origin_key, destination_key, departure_time, seats_left, status, version FROM trips WHERE trip_id = ?";
const SELECT_TRIP_DETAILS =
    "SELECT trip_id, driver_id, origin_city, origin_lat, origin_lon, destination_city, destination_lat, destination_lon, departure_time, price, seats_total, seats_left, status, pets, smoking, luggage FROM trips WHERE trip_id = ?";
const SELECT_BOOKINGS_BY_USER = "SELECT booking_id, trip_id, seats, status, created_at FROM bookings_by_user WHERE user_id = ?";
const SELECT_BOOKING_BY_ID = "SELECT booking_id, status, created_at FROM bookings WHERE booking_id = ?";
const SELECT_BOOKING_BY_TRIP = "SELECT booking_id, status FROM bookings_by_trip WHERE trip_id = ? AND user_id = ?";

const INSERT_BOOKING_BY_TRIP =
    "INSERT INTO bookings_by_trip (trip_id, user_id, booking_id, first_name, last_name, seats, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?) IF NOT EXISTS";
const RECLAIM_BOOKING_BY_TRIP =
    "UPDATE bookings_by_trip SET booking_id = ?, first_name = ?, last_name = ?, seats = ?, status = 'pending', created_at = ? WHERE trip_id = ? AND user_id = ? IF status = 'cancelled'";
const RELEASE_BOOKING_BY_TRIP =
    "UPDATE bookings_by_trip SET status = 'cancelled' WHERE trip_id = ? AND user_id = ? IF status = 'pending' AND booking_id = ?";
const CONFIRM_BOOKING_BY_TRIP =
    "UPDATE bookings_by_trip SET status = 'confirmed' WHERE trip_id = ? AND user_id = ? IF status = 'pending' AND booking_id = ?";
const UPDATE_TRIP_SEATS_PLANNED =
    "UPDATE trips SET seats_left = ?, version = ? WHERE trip_id = ? IF seats_left = ? AND status = 'planned' AND version = ?";
const RESTORE_TRIP_SEATS = "UPDATE trips SET seats_left = ?, version = ? WHERE trip_id = ? IF seats_left = ? AND version = ?";
const INSERT_BOOKING =
    "INSERT INTO bookings (booking_id, trip_id, user_id, seats, status, created_at) VALUES (?, ?, ?, ?, 'confirmed', ?) IF NOT EXISTS";
const CANCEL_BOOKING = "UPDATE bookings SET status = 'cancelled' WHERE booking_id = ? IF status = 'confirmed'";
const INSERT_BOOKING_BY_USER =
    "INSERT INTO bookings_by_user (user_id, created_at, booking_id, trip_id, seats, status) VALUES (?, ?, ?, ?, ?, ?)";
const UPDATE_TRIP_BY_DRIVER_SEATS =
    "UPDATE trips_by_driver SET seats_left = ? WHERE driver_id = ? AND departure_time = ? AND trip_id = ?";
const UPDATE_TRIP_BY_ROUTE_SEATS =
    "UPDATE trips_by_route_date SET seats_left = ? WHERE origin_key = ? AND destination_key = ? AND day = ? AND departure_time = ? AND trip_id = ?";

const PARIS_DATE_FORMAT = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
});

const EVENTS_STREAM = "events:trips";
const EVENTS_MAXLEN = 100000;

/** Formats a departure Date as a Cassandra LocalDate in Europe/Paris timezone (docs/bases/cassandra.md). */
function toParisLocalDate(date) {
    const [year, month, day] = PARIS_DATE_FORMAT.format(date).split("-").map(Number);
    return new LocalDate(year, month, day);
}

/** A write timeout or a client timeout leaves a lightweight transaction in doubt: it may have been applied. */
export function isUnknownOutcome(err) {
    return (
        err instanceof cassandra.errors.OperationTimedOutError ||
        (err instanceof cassandra.errors.ResponseError && err.code === responseErrorCodes.writeTimeout)
    );
}

function toTripSummary(row) {
    return {
        tripId: row.trip_id.toString(),
        driverId: row.driver_id.toString(),
        originKey: row.origin_key,
        destinationKey: row.destination_key,
        departureTime: row.departure_time,
        seatsLeft: row.seats_left,
        status: row.status,
        version: row.version ?? null,
    };
}

function toTripDetails(row) {
    return {
        id: row.trip_id.toString(),
        driverId: row.driver_id.toString(),
        origin: { city: row.origin_city, lat: row.origin_lat, lon: row.origin_lon },
        destination: { city: row.destination_city, lat: row.destination_lat, lon: row.destination_lon },
        departureTime: row.departure_time.toISOString(),
        price: row.price == null ? null : Number(row.price.toString()),
        seatsTotal: row.seats_total,
        seatsLeft: row.seats_left,
        status: row.status,
        options: { pets: row.pets, smoking: row.smoking, luggage: row.luggage },
    };
}

function toUserBooking(row) {
    return {
        id: row.booking_id.toString(),
        tripId: row.trip_id.toString(),
        seats: row.seats,
        status: row.status,
        createdAt: row.created_at,
    };
}

/**
 * Bookings in Cassandra (Q13, Q15) and booking events on Redis Stream `events:trips`.
 * Cassandra errors propagate unchanged so the service wraps them with withCassandra.
 * @param {() => import("cassandra-driver").Client | undefined} getCassandra
 * @param {() => import("redis").RedisClientType | undefined} getRedis
 */
export function createBookingModel(getCassandra, getRedis) {
    const execute = (query, params, options) => getCassandra().execute(query, params, options);

    async function publishTripEvent(type, { bookingId, tripId, seatsLeft, version, occurredAt }) {
        const redis = getRedis();
        if (!redis) return;
        const payload = JSON.stringify({
            type,
            id: bookingId,
            occurredAt: occurredAt.toISOString(),
            payload: { tripId, seatsLeft, version },
        });
        await redis.xAdd(
            EVENTS_STREAM,
            "*",
            { data: payload },
            { TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: EVENTS_MAXLEN } },
        );
    }

    return {
        /** Reads the reference trip row (including version) needed to validate and execute a booking. */
        async findTripForBooking(tripId) {
            const row = (await execute(SELECT_TRIP, [Uuid.fromString(tripId)], READ)).first();
            return row ? toTripSummary(row) : null;
        },

        /** Q15: lists a user's bookings (most recent first) using Cassandra pageState pagination. */
        async findByUser(userId, { limit = 20, cursor } = {}) {
            const options = cursor ? { ...READ, fetchSize: limit, pageState: cursor } : { ...READ, fetchSize: limit };
            const result = await execute(SELECT_BOOKINGS_BY_USER, [Uuid.fromString(userId)], options);
            return {
                items: result.rows.map(toUserBooking),
                nextCursor: result.pageState ?? null,
            };
        },

        /** Reads full trip details to enrich a user's booking list (Q15 / Q7). */
        async findTripDetailsById(tripId) {
            const row = (await execute(SELECT_TRIP_DETAILS, [Uuid.fromString(tripId)], READ)).first();
            return row ? toTripDetails(row) : null;
        },

        /**
         * Q13 step 1: claims the (trip_id, user_id) slot as 'pending'.
         * Reuses a previously cancelled row if one exists; returns false if already active/pending.
         */
        async claimPassengerSlot({ tripId, userId, bookingId, firstName, lastName, seats, createdAt }) {
            const tId = Uuid.fromString(tripId);
            const uId = Uuid.fromString(userId);
            const bId = Uuid.fromString(bookingId);

            const inserted = await execute(INSERT_BOOKING_BY_TRIP, [tId, uId, bId, firstName, lastName, seats, createdAt], LWT);
            if (inserted.wasApplied()) return true;

            const existing = inserted.first();
            if (existing?.status !== "cancelled") return false;

            const reclaimed = await execute(
                RECLAIM_BOOKING_BY_TRIP,
                [bId, firstName, lastName, seats, createdAt, tId, uId],
                LWT,
            );
            return reclaimed.wasApplied();
        },

        /**
         * Compensation step 1: releases a 'pending' slot back to 'cancelled' for this bookingId only.
         * On timeout (unknown outcome), re-reads in SERIAL to settle whether it was cancelled, confirmed, or still pending.
         * @returns {Promise<{ outcome: "released" | "already_confirmed" | "not_owned" }>}
         */
        async releasePassengerSlot({ tripId, userId, bookingId }) {
            const tId = Uuid.fromString(tripId);
            const uId = Uuid.fromString(userId);
            const bId = Uuid.fromString(bookingId);

            for (let attempt = 0; attempt < MAX_INSERT_BOOKING_ATTEMPTS; attempt += 1) {
                try {
                    const result = await execute(RELEASE_BOOKING_BY_TRIP, [tId, uId, bId], LWT);
                    if (result.wasApplied()) return { outcome: "released" };
                    const current = result.first();
                    if (current?.booking_id?.toString() === bookingId && current?.status === "confirmed") {
                        return { outcome: "already_confirmed" };
                    }
                    return { outcome: "not_owned" };
                } catch (err) {
                    if (!isUnknownOutcome(err)) throw err;
                    const row = (await execute(SELECT_BOOKING_BY_TRIP, [tId, uId], SERIAL_READ)).first();
                    const sameBooking = row?.booking_id?.toString() === bookingId;
                    if (sameBooking && row.status === "cancelled") return { outcome: "released" };
                    if (sameBooking && row.status === "confirmed") return { outcome: "already_confirmed" };
                    if (!sameBooking || row.status !== "pending") return { outcome: "not_owned" };
                }
            }
            throw AppError.serviceUnavailable();
        },

        /** Q13 step 2: atomically decrements seats_left and increments version on a planned trip. */
        async decrementTripSeats({ tripId, expectedSeatsLeft, expectedVersion, seats }) {
            const newSeatsLeft = expectedSeatsLeft - seats;
            const newVersion = (expectedVersion ?? 0) + 1;
            const result = await execute(
                UPDATE_TRIP_SEATS_PLANNED,
                [newSeatsLeft, newVersion, Uuid.fromString(tripId), expectedSeatsLeft, expectedVersion],
                LWT,
            );
            if (result.wasApplied()) {
                return { applied: true, seatsLeft: newSeatsLeft, version: newVersion };
            }
            const current = result.first();
            return {
                applied: false,
                exists: current?.seats_left !== undefined,
                currentSeatsLeft: current?.seats_left ?? null,
                currentStatus: current?.status ?? null,
                currentVersion: current?.version ?? null,
            };
        },

        /** Compensation step 2: restores seats_left and increments version without condition on status. */
        async restoreTripSeats({ tripId, expectedSeatsLeft, expectedVersion, seats }) {
            const restored = expectedSeatsLeft + seats;
            const newVersion = (expectedVersion ?? 0) + 1;
            const result = await execute(
                RESTORE_TRIP_SEATS,
                [restored, newVersion, Uuid.fromString(tripId), expectedSeatsLeft, expectedVersion],
                LWT,
            );
            if (result.wasApplied()) {
                return { applied: true, seatsLeft: restored, version: newVersion };
            }
            const current = result.first();
            return {
                applied: false,
                exists: current?.seats_left !== undefined,
                currentSeatsLeft: current?.seats_left ?? null,
                currentVersion: current?.version ?? null,
            };
        },

        /**
         * Q13 step 3a: inserts into bookings with IF NOT EXISTS (LWT, separate from bookings_by_user).
         * On timeout, re-reads in SERIAL: if present, returns its status and createdAt; if absent, retries up to 3 times.
         */
        async insertBooking({ bookingId, tripId, userId, seats, createdAt }) {
            const bId = Uuid.fromString(bookingId);
            const tId = Uuid.fromString(tripId);
            const uId = Uuid.fromString(userId);

            for (let attempt = 0; attempt < MAX_INSERT_BOOKING_ATTEMPTS; attempt += 1) {
                try {
                    const result = await execute(INSERT_BOOKING, [bId, tId, uId, seats, createdAt], LWT);
                    if (result.wasApplied()) {
                        return { status: "confirmed", createdAt };
                    }
                    const existing = result.first();
                    return { status: existing?.status ?? "confirmed", createdAt: existing?.created_at ?? createdAt };
                } catch (err) {
                    if (!isUnknownOutcome(err)) throw err;
                    const row = (await execute(SELECT_BOOKING_BY_ID, [bId], SERIAL_READ)).first();
                    if (row) {
                        return { status: row.status, createdAt: row.created_at };
                    }
                }
            }
            throw AppError.serviceUnavailable();
        },

        /** Q13 step 3b (and compensation step 3b): plain idempotent write to bookings_by_user. */
        async writeBookingByUser({ userId, createdAt, bookingId, tripId, seats, status }) {
            await execute(
                INSERT_BOOKING_BY_USER,
                [Uuid.fromString(userId), createdAt, Uuid.fromString(bookingId), Uuid.fromString(tripId), seats, status],
                WRITE,
            );
        },

        /** Compensation step 3a: cancels a confirmed row in bookings via LWT. */
        async cancelBooking({ bookingId }) {
            await execute(CANCEL_BOOKING, [Uuid.fromString(bookingId)], LWT);
        },

        /** Q13 step 4: confirms the passenger slot in bookings_by_trip for this bookingId only. */
        async confirmPassengerSlot({ tripId, userId, bookingId }) {
            const result = await execute(
                CONFIRM_BOOKING_BY_TRIP,
                [Uuid.fromString(tripId), Uuid.fromString(userId), Uuid.fromString(bookingId)],
                LWT,
            );
            return result.wasApplied();
        },

        /** Updates display copies of seats_left in trips_by_driver and trips_by_route_date (docs/bases/cassandra.md). */
        async updateTripSeatsCopies({ tripId, driverId, originKey, destinationKey, departureTime, seatsLeft }) {
            const tId = Uuid.fromString(tripId);
            const dId = Uuid.fromString(driverId);
            const day = toParisLocalDate(departureTime);
            await Promise.all([
                execute(UPDATE_TRIP_BY_DRIVER_SEATS, [seatsLeft, dId, departureTime, tId], WRITE),
                execute(UPDATE_TRIP_BY_ROUTE_SEATS, [seatsLeft, originKey, destinationKey, day, departureTime, tId], WRITE),
            ]);
        },

        /** Publishes booking.created (with trip version) to Redis Stream `events:trips`. */
        publishBookingCreated(params) {
            return publishTripEvent("booking.created", params);
        },

        /** Publishes booking.cancelled (with trip version) to Redis Stream `events:trips` after compensation. */
        publishBookingCancelled(params) {
            return publishTripEvent("booking.cancelled", params);
        },
    };
}

export const bookingModel = createBookingModel(
    () => cassandraClient,
    () => redisClient,
);
