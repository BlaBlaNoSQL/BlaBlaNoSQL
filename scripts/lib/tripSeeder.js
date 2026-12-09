import cassandra from "cassandra-driver";
import { parisDay } from "../../backend/utils/tripKeys.js";
import { runPool } from "./runPool.js";

const { BigDecimal, consistencies, LocalDate, Uuid } = cassandra.types;

/** Plain writes and reads (docs/bases/cassandra.md, "Cohérence"). */
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };
/** Lightweight transactions on trips, SERIAL like every other one of the project. */
const LWT = { ...QUORUM, serialConsistency: consistencies.serial };
/** Read that settles a lightweight transaction on trips before the copies are written from it. */
const SERIAL_READ = { prepare: true, consistency: consistencies.serial };

/** Columns of trips the scripts read: every one toSearchDocument uses is here (scripts/lib/mongoReindexer.js reads them too). */
export const TRIP_COLUMNS = [
    "trip_id",
    "driver_id",
    "origin_city",
    "origin_key",
    "origin_lat",
    "origin_lon",
    "destination_city",
    "destination_key",
    "destination_lat",
    "destination_lon",
    "departure_time",
    "price",
    "seats_total",
    "seats_left",
    "status",
    "version",
    "pets",
    "smoking",
    "luggage",
    "created_at",
];
const INSERT_TRIP = `INSERT INTO trips (${TRIP_COLUMNS.join(", ")}) VALUES (${TRIP_COLUMNS.map(() => "?").join(", ")}) IF NOT EXISTS`;
const SELECT_TRIP = `SELECT ${TRIP_COLUMNS.join(", ")} FROM trips WHERE trip_id = ?`;
const INSERT_BY_ROUTE =
    "INSERT INTO trips_by_route_date (origin_key, destination_key, day, departure_time, trip_id, origin_city, " +
    "destination_city, driver_id, price, seats_left) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const INSERT_BY_DRIVER =
    "INSERT INTO trips_by_driver (driver_id, departure_time, trip_id, origin_city, destination_city, price, seats_total, " +
    "seats_left, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
const SELECT_DRIVER = "SELECT first_name FROM users WHERE user_id = ?";

const DELETE_TRIP = "DELETE FROM trips WHERE trip_id = ? IF EXISTS";
const DELETE_BY_ROUTE =
    "DELETE FROM trips_by_route_date WHERE origin_key = ? AND destination_key = ? AND day = ? AND departure_time = ? " +
    "AND trip_id = ?";
const DELETE_BY_DRIVER = "DELETE FROM trips_by_driver WHERE driver_id = ? AND departure_time = ? AND trip_id = ?";
const SELECT_PASSENGERS = "SELECT user_id, booking_id FROM bookings_by_trip WHERE trip_id = ?";
const SELECT_BOOKINGS_OF_USER = "SELECT created_at, booking_id, trip_id FROM bookings_by_user WHERE user_id = ?";
/** bookings.status is written by lightweight transactions (Q13, Q14): its rows are deleted the same way, never in a BATCH. */
const DELETE_BOOKING = "DELETE FROM bookings WHERE booking_id = ? IF EXISTS";
const DELETE_BOOKING_BY_USER = "DELETE FROM bookings_by_user WHERE user_id = ? AND created_at = ? AND booking_id = ?";
const DELETE_BOOKINGS_OF_TRIP = "DELETE FROM bookings_by_trip WHERE trip_id = ?";
// Reviews of a trip (Q17, docs/bases/cassandra.md, "Avis et note moyenne"): reviews_by_trip is written by lightweight
// transaction, so it is read in SERIAL (a Q17 left pending is settled first) and its rows are deleted the same way.
const SELECT_REVIEWS_OF_TRIP = "SELECT author_id, target_id, review_id, created_at FROM reviews_by_trip WHERE trip_id = ?";
const DELETE_REVIEW_BY_USER = "DELETE FROM reviews_by_user WHERE target_user_id = ? AND created_at = ? AND review_id = ?";
const DELETE_REVIEW_OF_TRIP = "DELETE FROM reviews_by_trip WHERE trip_id = ? AND author_id = ? AND target_id = ? IF EXISTS";

/** Values of a demo trip for INSERT_TRIP, in TRIP_COLUMNS order, with the driver types. */
function tripParams(trip) {
    return TRIP_COLUMNS.map((column) => {
        if (column === "trip_id" || column === "driver_id") return Uuid.fromString(trip[column]);
        if (column === "price") return BigDecimal.fromString(trip.price);
        return trip[column];
    });
}

/** Day of the trips_by_route_date partition: the departure day in Paris time. */
const dayOf = (row) => LocalDate.fromString(parisDay(row.departure_time));

/**
 * Search copy of a trip in MongoDB (docs/bases/mongodb.md, "Un document"), built from the Cassandra row, as
 * scripts/reindex-mongo.js builds it. updatedAt is the creation date, so that loading again writes the same
 * document; its real source is an open point of docs/bases/mongodb.md (consumer and API), to follow once settled.
 * An option left empty in Cassandra (null: the API writes `?? null` for an option not given) is left out, and so is
 * `options` when none is set: the validation accepts a missing option, never a null one.
 * @param {object} row Row of the trips table, as the driver returns it
 * @param {string} driverName First name of the driver
 */
export function toSearchDocument(row, driverName) {
    const options = Object.fromEntries(
        [
            ["pets", row.pets],
            ["smoking", row.smoking],
            ["luggage", row.luggage],
        ].filter(([, value]) => value !== null && value !== undefined),
    );
    return {
        _id: row.trip_id.toString(),
        origin: { city: row.origin_city, location: { type: "Point", coordinates: [row.origin_lon, row.origin_lat] } },
        destination: {
            city: row.destination_city,
            location: { type: "Point", coordinates: [row.destination_lon, row.destination_lat] },
        },
        departureTime: row.departure_time,
        // decimal comes back as a BigDecimal: MongoDB and the JSON answers need a number
        price: Number(row.price.toString()),
        seatsTotal: row.seats_total,
        seatsLeft: row.seats_left,
        status: row.status,
        // No review yet on demo trips: rating null, as the validation allows
        driver: { id: row.driver_id.toString(), name: driverName, rating: null, ratingCount: 0 },
        ...(Object.keys(options).length > 0 && { options }),
        updatedAt: row.created_at,
    };
}

/**
 * Loads and removes the demo trips.
 * @param {{
 *   client: { execute: Function, batch: Function },
 *   collection: { replaceOne: Function, deleteOne: Function },
 *   ratingReconciler?: { reconcileUser: Function },
 * }} deps Cassandra client, MongoDB trips_search collection and, for reset, the rating reconciliation of
 *   lib/ratingReconciler.js (issue #122); replaced in tests
 */
export function createTripSeeder({ client, collection, ratingReconciler }) {
    const driverNames = new Map();

    async function driverName(driverId) {
        const key = driverId.toString();
        if (!driverNames.has(key)) {
            const row = (await client.execute(SELECT_DRIVER, [driverId], QUORUM)).first();
            if (!row?.first_name) {
                throw new Error(`driver ${key} not found in users: load database/seed-users.cql first`);
            }
            driverNames.set(key, row.first_name);
        }
        return driverNames.get(key);
    }

    async function readTrip(id) {
        return (await client.execute(SELECT_TRIP, [Uuid.fromString(id)], SERIAL_READ)).first();
    }

    /** Copies of trips_by_route_date and trips_by_driver, written from the trips row: one logged BATCH (Q6). */
    async function writeCopies(row) {
        await client.batch(
            [
                {
                    query: INSERT_BY_ROUTE,
                    params: [
                        row.origin_key,
                        row.destination_key,
                        dayOf(row),
                        row.departure_time,
                        row.trip_id,
                        row.origin_city,
                        row.destination_city,
                        row.driver_id,
                        row.price,
                        row.seats_left,
                    ],
                },
                {
                    query: INSERT_BY_DRIVER,
                    params: [
                        row.driver_id,
                        row.departure_time,
                        row.trip_id,
                        row.origin_city,
                        row.destination_city,
                        row.price,
                        row.seats_total,
                        row.seats_left,
                        row.status,
                    ],
                },
            ],
            { ...QUORUM, logged: true },
        );
    }

    /**
     * Loads one trip. trips is written only if absent (IF NOT EXISTS): a trip already there keeps its dates and its
     * remaining seats (bookings made during a test). The copies and the MongoDB document are then rewritten from the
     * trips row as it is: loading again finishes a load that stopped half way, and never creates a duplicate.
     * @returns {Promise<boolean>} true when the trip was created, false when it was already there
     */
    async function seedTrip(trip) {
        const created = (await client.execute(INSERT_TRIP, tripParams(trip), LWT)).wasApplied();
        const row = await readTrip(trip.trip_id);
        if (!row) throw new Error(`trip ${trip.trip_id} not found right after its insertion`);
        const name = await driverName(row.driver_id);
        await writeCopies(row);
        await collection.replaceOne({ _id: trip.trip_id }, toSearchDocument(row, name), { upsert: true });
        return created;
    }

    /**
     * Removes every booking of a trip from the three bookings tables, older ones included: Q13 reuses the
     * bookings_by_trip row of a passenger who books again after cancelling, so the first booking is only found through
     * bookings_by_user. Its key (created_at) is read there, never assumed equal to the one of bookings_by_trip.
     * The bookings row goes first and the bookings_by_user row second: a reset that stops in between finds the booking
     * again through bookings_by_user when it is run again.
     * @returns {Promise<number>} Number of bookings removed
     */
    async function removeBookings(id) {
        const passengers = (await client.execute(SELECT_PASSENGERS, [id], QUORUM)).rows;
        const removed = new Set();
        for (const passenger of passengers) {
            const ofUser = (await client.execute(SELECT_BOOKINGS_OF_USER, [passenger.user_id], QUORUM)).rows;
            for (const booking of ofUser.filter((row) => row.trip_id.equals(id))) {
                await client.execute(DELETE_BOOKING, [booking.booking_id], LWT);
                await client.execute(
                    DELETE_BOOKING_BY_USER,
                    [passenger.user_id, booking.created_at, booking.booking_id],
                    QUORUM,
                );
                removed.add(booking.booking_id.toString());
            }
            // The current booking is not in bookings_by_user when Q13 stopped before writing it: step 3 writes bookings
            // first, by lightweight transaction, then bookings_by_user apart (docs/bases/requetes.md). The bookings row
            // may then exist or not (Q13 stopped before step 3): IF EXISTS deletes it and says whether there was one.
            if (!removed.has(passenger.booking_id.toString())) {
                const lone = await client.execute(DELETE_BOOKING, [passenger.booking_id], LWT);
                if (lone.wasApplied()) removed.add(passenger.booking_id.toString());
            }
        }
        await client.execute(DELETE_BOOKINGS_OF_TRIP, [id], QUORUM);
        return removed.size;
    }

    /**
     * Removes the reviews of a trip and corrects the ratings of the people they rated (issue #121). A counter cannot be
     * given a value, and subtracting the removed ratings would subtract them twice if a reset that stopped half way is
     * run again. So the counters of each person rated are recomputed from the reviews left (reviews_by_user), the
     * procedure "Recalculer une note" of docs/bases/cassandra.md, which gives the same result however many times it runs.
     * Order: reviews_by_user rows, then the recomputation, then the reviews_by_trip rows last: they are the only way to
     * find the people rated, so a reset that stops half way finds them again.
     * @returns {Promise<{ reviews: number, ratings: number }>} Reviews removed, people whose rating was recomputed
     */
    async function removeReviews(id) {
        const reviews = (await client.execute(SELECT_REVIEWS_OF_TRIP, [id], SERIAL_READ)).rows;
        if (reviews.length === 0) return { reviews: 0, ratings: 0 };
        if (!ratingReconciler) throw new Error(`trip ${id} has reviews: reset needs the rating reconciliation`);

        for (const review of reviews) {
            await client.execute(DELETE_REVIEW_BY_USER, [review.target_id, review.created_at, review.review_id], QUORUM);
        }
        const targets = new Map(reviews.map((review) => [review.target_id.toString(), review.target_id]));
        for (const target of targets.values()) {
            const result = await ratingReconciler.reconcileUser(target, { apply: true });
            if (result.status !== "ok" && result.status !== "fixed") {
                throw new Error(`rating of ${target} not recomputed (${result.status}: ${result.reason}): run the reset again`);
            }
        }
        let removed = 0;
        for (const review of reviews) {
            const deleted = await client.execute(DELETE_REVIEW_OF_TRIP, [id, review.author_id, review.target_id], LWT);
            if (deleted.wasApplied()) removed += 1;
        }
        return { reviews: removed, ratings: targets.size };
    }

    /**
     * Removes one demo trip, its reviews, its bookings, its copies and its MongoDB document, so that it can be loaded
     * again with fresh dates. The trips row goes last: it holds the keys of the copies, so a reset that stops half way
     * can be run again and still finds them. Only ever called with the fixed ids of the demo trips.
     * @returns {Promise<{ removed: boolean, bookings: number, reviews: number, ratings: number }>}
     */
    async function removeTrip(tripIdText) {
        const id = Uuid.fromString(tripIdText);
        const row = await readTrip(tripIdText);
        // Reviews before bookings: neither step needs the other. A reset assumes a base without traffic: a review
        // posted while it runs (Q17 still finds the participation in bookings_by_trip) would survive it, and be counted.
        const { reviews, ratings } = await removeReviews(id);
        const bookings = await removeBookings(id);
        if (row) {
            await client.batch(
                [
                    {
                        query: DELETE_BY_ROUTE,
                        params: [row.origin_key, row.destination_key, dayOf(row), row.departure_time, id],
                    },
                    { query: DELETE_BY_DRIVER, params: [row.driver_id, row.departure_time, id] },
                ],
                { ...QUORUM, logged: true },
            );
        }
        await collection.deleteOne({ _id: tripIdText });
        if (row) await client.execute(DELETE_TRIP, [id], LWT);
        return { removed: Boolean(row), bookings, reviews, ratings };
    }

    return {
        /**
         * @param {object[]} trips Rows of trips: from buildDemoTrips, or from the open data import (lib/openData.js)
         * @param {{ concurrency?: number }} [options] Trips loaded at the same time (1: one after the other)
         * @returns {Promise<{ created: number, existing: number }>}
         */
        async seed(trips, { concurrency = 1 } = {}) {
            let created = 0;
            await runPool(trips, concurrency, async (trip) => {
                if (await seedTrip(trip)) created += 1;
            });
            return { created, existing: trips.length - created };
        },

        /**
         * @param {string[]} ids Fixed ids of the demo trips
         * @returns {Promise<{ removed: number, bookings: number, reviews: number, ratings: number }>} ratings: people
         *   whose rating was recomputed (one person rated on two trips counts twice)
         */
        async reset(ids) {
            const total = { removed: 0, bookings: 0, reviews: 0, ratings: 0 };
            for (const id of ids) {
                const result = await removeTrip(id);
                if (result.removed) total.removed += 1;
                total.bookings += result.bookings;
                total.reviews += result.reviews;
                total.ratings += result.ratings;
            }
            return total;
        },
    };
}
