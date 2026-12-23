import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { parisDay } from "../utils/tripKeys.js";
import { copyStatements, deleteCopyStatements, FIRST_VERSION, INSERT_TRIP, tripParams } from "./tripStatements.js";

const { consistencies, BigDecimal, LocalDate, Uuid } = cassandra.types;

/** Q6, Q7 and Q9 (docs/bases/requetes.md). */
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };
/** Q10 is the fallback search: a display copy, LOCAL_ONE is enough (docs/bases/requetes.md). */
const ONE = { prepare: true, consistency: consistencies.localOne };

/** Lightweight transactions of Q8 (docs/bases/requetes.md: SERIAL + LOCAL_QUORUM). */
const LWT = { ...QUORUM, serialConsistency: consistencies.serial };
/** Read before a transaction of Q8, and read that settles one left in doubt by a timeout. */
const SERIAL_READ = { prepare: true, consistency: consistencies.serial };
/** Copies of Q8: same keys and values when sent again, so the driver may retry the batch. */
const COPIES = { ...QUORUM, logged: true, isIdempotent: true };

const SELECT_BY_ID = "SELECT * FROM trips WHERE trip_id = ?";
const SELECT_BY_ROUTE_DATE = `SELECT trip_id, driver_id, origin_city, destination_city, departure_time, price,
    seats_left FROM trips_by_route_date WHERE origin_key = ? AND destination_key = ? AND day = ? LIMIT ?`;
const SELECT_BY_DRIVER = `SELECT trip_id, origin_city, destination_city, departure_time, price, seats_total, seats_left,
    status FROM trips_by_driver WHERE driver_id = ?`;

/** Columns of trips written by Q8 for each field of PUT /trips/:id. */
const COLUMNS_OF = {
    origin: ["origin_city", "origin_key", "origin_lat", "origin_lon"],
    destination: ["destination_city", "destination_key", "destination_lat", "destination_lon"],
    departureTime: ["departure_time"],
    price: ["price"],
    seatsTotal: ["seats_total", "seats_left"],
    status: ["status"],
    options: ["pets", "smoking", "luggage"],
};
/** Values read that every transaction of Q8 puts in its condition, so that the copies are found at their keys. */
const READ_CONDITION = "version = ? AND origin_key = ? AND destination_key = ? AND departure_time = ?";

/**
 * A trip with what Q8 needs and the API does not show: its keys, and its version (null on a row written before the
 * column: the condition must then get null, never 0).
 * @typedef {{ trip: ReturnType<typeof toTrip>, originKey: string, destinationKey: string, version: number | null }} StoredTrip
 */

/** Row of trips → trip of docs/api/api-rest.md. Absent options stay null: the driver did not say. */
function toTrip(row) {
    return {
        id: row.trip_id.toString(),
        driverId: row.driver_id.toString(),
        origin: { city: row.origin_city, lat: row.origin_lat, lon: row.origin_lon },
        destination: { city: row.destination_city, lat: row.destination_lat, lon: row.destination_lon },
        departureTime: row.departure_time.toISOString(),
        price: row.price.toNumber(),
        seatsTotal: row.seats_total,
        seatsLeft: row.seats_left,
        status: row.status,
        options: { pets: row.pets, smoking: row.smoking, luggage: row.luggage },
        createdAt: row.created_at.toISOString(),
    };
}

/** Trip → row of trips, with the driver types. */
function toRow({ trip, originKey, destinationKey, version }) {
    const { origin, destination, options } = trip;
    return {
        trip_id: Uuid.fromString(trip.id),
        driver_id: Uuid.fromString(trip.driverId),
        origin_city: origin.city,
        origin_key: originKey,
        origin_lat: origin.lat,
        origin_lon: origin.lon,
        destination_city: destination.city,
        destination_key: destinationKey,
        destination_lat: destination.lat,
        destination_lon: destination.lon,
        departure_time: new Date(trip.departureTime),
        price: BigDecimal.fromString(String(trip.price)),
        seats_total: trip.seatsTotal,
        seats_left: trip.seatsLeft,
        status: trip.status,
        version,
        pets: options.pets,
        smoking: options.smoking,
        luggage: options.luggage,
        created_at: new Date(trip.createdAt),
    };
}

const readCondition = (row) => [row.version, row.origin_key, row.destination_key, row.departure_time];
const dayOf = (row) => LocalDate.fromString(parisDay(row.departure_time));

/**
 * Answer of a transaction of Q8. "gone": the row does not exist, no condition column comes back (never read absence on
 * version, which is null on an old trip that exists).
 * @returns {"applied" | "refused" | "gone"}
 */
function outcome(result) {
    if (result.wasApplied()) return "applied";
    const row = result.first();
    return row?.origin_key == null && row?.seats_left == null ? "gone" : "refused";
}

/**
 * False for a partial row of a copy: seats_left written late (Q13, Q14) under a key Q8 has just removed creates a row
 * with its key and seats_left only (docs/bases/cassandra.md, "Copies et Q8 rapprochées").
 */
const isWhole = (row) => row.price != null;

/** Row of trips_by_driver → item of GET /users/me/trips. */
function toDriverItem(row) {
    return {
        id: row.trip_id.toString(),
        originCity: row.origin_city,
        destinationCity: row.destination_city,
        departureTime: row.departure_time.toISOString(),
        price: row.price.toNumber(),
        seatsTotal: row.seats_total,
        seatsLeft: row.seats_left,
        status: row.status,
    };
}

/** Row of trips_by_route_date: only what this copy holds (no status, no options, no driver name or rating). */
function toSearchItem(row) {
    return {
        id: row.trip_id.toString(),
        origin: { city: row.origin_city },
        destination: { city: row.destination_city },
        departureTime: row.departure_time.toISOString(),
        price: row.price.toNumber(),
        seatsLeft: row.seats_left,
        driver: { id: row.driver_id.toString() },
    };
}

/**
 * Trips in Cassandra: tables trips, trips_by_route_date and trips_by_driver (docs/bases/cassandra.md).
 * Cassandra errors propagate unchanged (the service turns an outage into 503).
 * @param {() => import("cassandra-driver").Client | undefined} getClient Read at call time
 */
export function createTripModel(getClient) {
    return {
        /**
         * Q6: one logged BATCH over the three tables, statements of tripStatements.js (shared with the demo trips
         * loader). seats_left is written without condition: the trip is new, no booking can target it yet
         * (docs/bases/cassandra.md, "Q6, publier"). trips.version starts at 1.
         * @param {ReturnType<typeof toTrip>} trip
         * @param {{ originKey: string, destinationKey: string, day: string }} keys Normalized cities, Paris day
         */
        async insert(trip, { originKey, destinationKey, day }) {
            const row = toRow({ trip, originKey, destinationKey, version: FIRST_VERSION });
            await getClient().batch(
                [{ query: INSERT_TRIP, params: tripParams(row) }, ...copyStatements(row, LocalDate.fromString(day))],
                { ...QUORUM, logged: true },
            );
        },

        /**
         * Q7: one trip by its id.
         * @param {string} tripId Already validated UUID
         * @returns {Promise<ReturnType<typeof toTrip> | null>}
         */
        async findById(tripId) {
            const row = (await getClient().execute(SELECT_BY_ID, [Uuid.fromString(tripId)], QUORUM)).first();
            return row ? toTrip(row) : null;
        },

        /**
         * Q10: trips of one route and one Paris day, by departure time.
         * @param {{ originKey: string, destinationKey: string, day: string }} keys
         * @param {number} limit
         * @returns {Promise<ReturnType<typeof toSearchItem>[]>}
         */
        async findByRouteAndDay({ originKey, destinationKey, day }, limit) {
            const result = await getClient().execute(
                SELECT_BY_ROUTE_DATE,
                [originKey, destinationKey, LocalDate.fromString(day), limit],
                ONE,
            );
            return result.rows.filter(isWhole).map(toSearchItem);
        },

        /**
         * Q9: trips published by a driver, latest departure first, one page at a time (Cassandra pageState). Partial
         * rows are skipped: a page may then hold fewer items than `limit` and still have a next one.
         * @param {string} driverId
         * @param {{ limit?: number, cursor?: string }} [page]
         * @returns {Promise<{ items: ReturnType<typeof toDriverItem>[], nextCursor: string | null }>}
         */
        async findByDriver(driverId, { limit = 20, cursor } = {}) {
            const options = cursor ? { ...QUORUM, fetchSize: limit, pageState: cursor } : { ...QUORUM, fetchSize: limit };
            const { rows, pageState } = await getClient().execute(SELECT_BY_DRIVER, [Uuid.fromString(driverId)], options);
            return {
                items: rows.filter(isWhole).map(toDriverItem),
                nextCursor: rows.length === 0 ? null : (pageState ?? null),
            };
        },

        /**
         * Q8: the trip as its transactions need it, in SERIAL so that it sees every committed one.
         * @param {string} tripId Already validated UUID
         * @returns {Promise<StoredTrip | null>}
         */
        async findStored(tripId) {
            const row = (await getClient().execute(SELECT_BY_ID, [Uuid.fromString(tripId)], SERIAL_READ)).first();
            if (!row) return null;
            return {
                trip: toTrip(row),
                originKey: row.origin_key,
                destinationKey: row.destination_key,
                version: row.version ?? null,
            };
        },

        /**
         * Q8: one lightweight transaction on trips, applied only if nothing changed since `read`. The copies are left
         * to replaceCopies: a transaction cannot share a BATCH with other partitions.
         * @param {StoredTrip} read
         * @param {StoredTrip} next Same trip after the change, version included
         * @param {string[]} fields Fields of COLUMNS_OF to write; seatsTotal only when the number of seats changes
         * @returns {Promise<"applied" | "refused" | "gone">}
         */
        async update(read, next, fields) {
            const before = toRow(read);
            const after = toRow(next);
            const columns = [...fields.flatMap((field) => COLUMNS_OF[field]), "version"];
            const seats = fields.includes("seatsTotal");
            const query =
                `UPDATE trips SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE trip_id = ? ` +
                `IF ${READ_CONDITION}${seats ? " AND seats_left = ? AND seats_total = ?" : ""}`;
            const params = [...columns.map((column) => after[column]), before.trip_id, ...readCondition(before)];
            if (seats) params.push(before.seats_left, before.seats_total);
            return outcome(await getClient().execute(query, params, LWT));
        },

        /**
         * Q8: deletes the row of trips if nothing changed since `read`.
         * @param {StoredTrip} read
         * @returns {Promise<"applied" | "refused" | "gone">}
         */
        async remove(read) {
            const row = toRow(read);
            const query = `DELETE FROM trips WHERE trip_id = ? IF ${READ_CONDITION}`;
            return outcome(await getClient().execute(query, [row.trip_id, ...readCondition(row)], LWT));
        },

        /**
         * Q8: one logged BATCH on the two copies only. Removes them at every key of `reads`, except a key the trip still
         * has: a DELETE and an INSERT of the same row in one BATCH share their timestamp, and the DELETE would win.
         * @param {StoredTrip[]} reads The trip as read before the change
         * @param {StoredTrip | null} after The trip as written; null once deleted
         */
        async replaceCopies(reads, after) {
            const keyOf = ({ query, params }) => JSON.stringify([query, params]);
            const deletionsOf = (stored) => {
                const row = toRow(stored);
                return deleteCopyStatements(row, dayOf(row)).map((statement) => [keyOf(statement), statement]);
            };
            const deletions = new Map(reads.flatMap(deletionsOf));
            const writes = [];
            if (after) {
                for (const [key] of deletionsOf(after)) deletions.delete(key);
                const row = toRow(after);
                writes.push(...copyStatements(row, dayOf(row)));
            }
            await getClient().batch([...deletions.values(), ...writes], COPIES);
        },
    };
}

export const tripModel = createTripModel(() => cassandraClient);
