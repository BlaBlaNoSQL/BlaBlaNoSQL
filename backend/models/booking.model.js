import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { redisClient } from "../config/redis.js";

const { consistencies, LocalDate, Uuid } = cassandra.types;

/** Plain reads and logged batches (docs/bases/cassandra.md, "Trajets et réservations"). */
const READ = { prepare: true, consistency: consistencies.localQuorum };
const WRITE = { prepare: true, consistency: consistencies.localQuorum };
/** Lightweight transactions: SERIAL, as for accounts. */
const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };

const SELECT_TRIP =
    "SELECT trip_id, driver_id, origin_key, destination_key, departure_time, seats_left, status FROM trips WHERE trip_id = ?";
const SELECT_TRIP_DETAILS =
    "SELECT trip_id, driver_id, origin_city, origin_lat, origin_lon, destination_city, destination_lat, destination_lon, departure_time, price, seats_total, seats_left, status, pets, smoking, luggage FROM trips WHERE trip_id = ?";
const SELECT_BOOKINGS_BY_USER = "SELECT booking_id, trip_id, seats, status, created_at FROM bookings_by_user WHERE user_id = ?";
const INSERT_BOOKING_BY_TRIP =
    "INSERT INTO bookings_by_trip (trip_id, user_id, booking_id, first_name, last_name, seats, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?) IF NOT EXISTS";
const RECLAIM_BOOKING_BY_TRIP =
    "UPDATE bookings_by_trip SET booking_id = ?, first_name = ?, last_name = ?, seats = ?, status = 'pending', created_at = ? WHERE trip_id = ? AND user_id = ? IF status = 'cancelled'";
const RELEASE_BOOKING_BY_TRIP =
    "UPDATE bookings_by_trip SET status = 'cancelled' WHERE trip_id = ? AND user_id = ? IF status = 'pending'";
const CONFIRM_BOOKING_BY_TRIP =
    "UPDATE bookings_by_trip SET status = 'confirmed' WHERE trip_id = ? AND user_id = ? IF status = 'pending'";
const UPDATE_TRIP_SEATS_PLANNED = "UPDATE trips SET seats_left = ? WHERE trip_id = ? IF seats_left = ? AND status = 'planned'";
const RESTORE_TRIP_SEATS = "UPDATE trips SET seats_left = ? WHERE trip_id = ? IF seats_left = ?";
const INSERT_BOOKING =
    "INSERT INTO bookings (booking_id, trip_id, user_id, seats, status, created_at) VALUES (?, ?, ?, ?, 'confirmed', ?)";
const INSERT_BOOKING_BY_USER =
    "INSERT INTO bookings_by_user (user_id, created_at, booking_id, trip_id, seats, status) VALUES (?, ?, ?, ?, ?, 'confirmed')";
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

function toTripSummary(row) {
    return {
        tripId: row.trip_id.toString(),
        driverId: row.driver_id.toString(),
        originKey: row.origin_key,
        destinationKey: row.destination_key,
        departureTime: row.departure_time,
        seatsLeft: row.seats_left,
        status: row.status,
    };
}

function toTripDetails(row) {
    return {
        id: row.trip_id.toString(),
        driverId: row.driver_id.toString(),
        origin: { city: row.origin_city, lat: row.origin_lat, lon: row.origin_lon },
        destination: { city: row.destination_city, lat: row.destination_lat, lon: row.destination_lon },
        departureTime: row.departure_time.toISOString(),
        price: Number(row.price.toString()),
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
 * Bookings in Cassandra (Q13) and booking events on Redis Stream `events:trips`.
 * Cassandra errors propagate unchanged so the service wraps them with withCassandra.
 * @param {() => import("cassandra-driver").Client | undefined} getCassandra
 * @param {() => import("redis").RedisClientType | undefined} getRedis
 */
export function createBookingModel(getCassandra, getRedis) {
    const execute = (query, params, options) => getCassandra().execute(query, params, options);

    return {
        /** Reads the reference trip row needed to validate and execute a booking. */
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

        /** Compensation for Q13 step 1: releases a 'pending' slot back to 'cancelled'. */
        async releasePassengerSlot({ tripId, userId }) {
            await execute(RELEASE_BOOKING_BY_TRIP, [Uuid.fromString(tripId), Uuid.fromString(userId)], LWT);
        },

        /** Q13 step 2: atomically decrements seats_left on a planned trip via lightweight transaction. */
        async decrementTripSeats({ tripId, expectedSeatsLeft, seats }) {
            const newSeatsLeft = expectedSeatsLeft - seats;
            const result = await execute(
                UPDATE_TRIP_SEATS_PLANNED,
                [newSeatsLeft, Uuid.fromString(tripId), expectedSeatsLeft],
                LWT,
            );
            if (result.wasApplied()) {
                return { applied: true, seatsLeft: newSeatsLeft };
            }
            const current = result.first();
            return {
                applied: false,
                currentSeatsLeft: current?.seats_left ?? null,
                currentStatus: current?.status ?? null,
            };
        },

        /** Compensation for Q13 step 2: restores seats_left when a later step fails. */
        async restoreTripSeats({ tripId, expectedSeatsLeft, seats }) {
            const restored = expectedSeatsLeft + seats;
            const result = await execute(RESTORE_TRIP_SEATS, [restored, Uuid.fromString(tripId), expectedSeatsLeft], LWT);
            return result.wasApplied();
        },

        /** Q13 step 3: writes confirmed rows to bookings and bookings_by_user in a logged batch. */
        async writeBookingTables({ bookingId, tripId, userId, seats, createdAt }) {
            const bId = Uuid.fromString(bookingId);
            const tId = Uuid.fromString(tripId);
            const uId = Uuid.fromString(userId);
            await getCassandra().batch(
                [
                    { query: INSERT_BOOKING, params: [bId, tId, uId, seats, createdAt] },
                    { query: INSERT_BOOKING_BY_USER, params: [uId, createdAt, bId, tId, seats] },
                ],
                WRITE,
            );
        },

        /** Q13 step 4: confirms the passenger slot in bookings_by_trip. */
        async confirmPassengerSlot({ tripId, userId }) {
            const result = await execute(CONFIRM_BOOKING_BY_TRIP, [Uuid.fromString(tripId), Uuid.fromString(userId)], LWT);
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

        /** Publishes booking.created to Redis Stream `events:trips` after Cassandra writes succeed. */
        async publishBookingCreated({ bookingId, tripId, seatsLeft, occurredAt }) {
            const redis = getRedis();
            if (!redis) return;
            const payload = JSON.stringify({
                type: "booking.created",
                id: bookingId,
                occurredAt: occurredAt.toISOString(),
                payload: { tripId, seatsLeft },
            });
            await redis.xAdd(
                EVENTS_STREAM,
                "*",
                { data: payload },
                { TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: EVENTS_MAXLEN } },
            );
        },
    };
}

export const bookingModel = createBookingModel(
    () => cassandraClient,
    () => redisClient,
);
