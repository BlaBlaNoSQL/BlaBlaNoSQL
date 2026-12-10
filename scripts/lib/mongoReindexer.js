import cassandra from "cassandra-driver";
import { TRIP_COLUMNS } from "../../backend/models/tripStatements.js";
import { toSearchDocument } from "./searchDocument.js";

const { consistencies } = cassandra.types;

/** Reads of the reference rows (docs/bases/cassandra.md, "Cohérence"). */
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };

/** Trips read from Cassandra, and written to MongoDB, per round trip. */
export const PAGE_SIZE = 500;

// Whole table, page by page (token ranges): a maintenance read, never a query of the API. No WHERE, so no ALLOW FILTERING.
// Every column written at publication (TRIP_COLUMNS, Q6): a column toSearchDocument starts reading cannot be forgotten here.
const SELECT_ALL_TRIPS = `SELECT ${TRIP_COLUMNS.join(", ")} FROM trips`;
const SELECT_DRIVER = "SELECT first_name FROM users WHERE user_id = ?";
// Q19, driver rating only: the one trips_search shows (docs/bases/cassandra.md, "Une note par rôle").
const SELECT_RATING = "SELECT rating_sum, rating_count FROM user_rating WHERE user_id = ? AND role = ?";

/** Duplicate key: the upsert found no copy to replace and could not insert one, the copy is newer or deleted. */
const DUPLICATE_KEY = 11000;

/** A counter column comes back as a Long, or null when it was never incremented. */
const counter = (value) => (value == null ? 0 : value.toNumber());

/**
 * Average rating, rounded to 2 decimals; null without a review. A copy of average in backend/services/review.service.js
 * (the value review.created carries), to change with it.
 */
export function average(sum, count) {
    return count === 0 ? null : Math.round((sum / count) * 100) / 100;
}

/**
 * Search document of a row, with `version` (trips.version) when Cassandra has one. A trip never written by a
 * lightweight transaction has none, and counts as 0, as for the consumer. The driver rating comes from user_rating
 * (role driver), as review.created carries it.
 * @param {object} row
 * @param {{ name: string, rating: number | null, ratingCount: number }} driver
 */
function searchDocument(row, { name, rating, ratingCount }) {
    const doc = toSearchDocument(row, name);
    const withRating = { ...doc, driver: { ...doc.driver, rating, ratingCount } };
    return row.version === null || row.version === undefined ? withRating : { ...withRating, version: row.version };
}

/**
 * Same conditional write as the trip-indexer consumer for trip.created and trip.updated (docs/bases/mongodb.md, "Le
 * consommateur trip-indexer"): a copy of liveNotNewerThan and replaceKeepingNewerRating of
 * backend/models/tripSearch.model.js, to change with them (importing the backend model would bring backend/config and
 * its dependencies into scripts/). The copy is replaced only when it is not newer and
 * not deleted, created when missing; otherwise the upsert fails on the duplicate _id and the copy stays. The driver
 * rating of the copy is kept when it counts more reviews of the same driver: a review.created applied after the read of
 * user_rating. Values go through $literal, so that a text starting with `$` is never read as a field path.
 */
function conditionalReplace(doc) {
    const version = doc.version ?? 0;
    const newerRating = {
        $and: [
            { $eq: ["$driver.id", { $literal: doc.driver.id }] },
            { $gt: ["$driver.ratingCount", { $literal: doc.driver.ratingCount }] },
        ],
    };
    const copyRating = { rating: "$driver.rating", ratingCount: "$driver.ratingCount" };
    const driver = {
        $mergeObjects: [{ $literal: doc.driver }, { $cond: { if: newerRating, then: copyRating, else: {} } }],
    };
    return {
        updateOne: {
            filter: { _id: doc._id, version: { $not: { $gt: version } }, status: { $ne: "deleted" } },
            update: [{ $replaceWith: { $mergeObjects: [{ $literal: doc }, { driver }] } }],
            upsert: true,
        },
    };
}

/**
 * Rebuilds the MongoDB search copy from Cassandra (issue #19): writes one document per row of trips, built by
 * toSearchDocument like the demo trips, with its version, unless the copy is newer; then removes the documents of trips
 * no longer written, except those changed since the start (written by the consumer meanwhile). Nothing is removed when
 * the read fails. Usage: docs/bases/mongodb.md, "Reconstruire la copie".
 * @param {{ client: { execute: Function }, collection: { deleteMany: Function, bulkWrite: Function },
 *   now?: () => Date }} deps Cassandra client and MongoDB trips_search collection; replaced in tests
 */
export function createMongoReindexer({ client, collection, now = () => new Date() }) {
    const drivers = new Map();

    /**
     * First name and driver rating of a driver, read once per driver; null when the profile is missing or has no first
     * name (the rating is then not read).
     * @returns {Promise<{ name: string, rating: number | null, ratingCount: number } | null>}
     */
    async function readDriver(driverId) {
        const name = (await client.execute(SELECT_DRIVER, [driverId], QUORUM)).first()?.first_name;
        if (!name) return null;
        const row = (await client.execute(SELECT_RATING, [driverId, "driver"], QUORUM)).first();
        const ratingCount = counter(row?.rating_count);
        return { name, rating: average(counter(row?.rating_sum), ratingCount), ratingCount };
    }

    async function driver(driverId) {
        const key = driverId.toString();
        if (!drivers.has(key)) drivers.set(key, await readDriver(driverId));
        return drivers.get(key);
    }

    /** Pages of the trips table, until the driver returns no page state. */
    async function* tripPages() {
        let pageState;
        do {
            const page = await client.execute(SELECT_ALL_TRIPS, [], { ...QUORUM, fetchSize: PAGE_SIZE, pageState });
            yield page.rows;
            pageState = page.pageState;
        } while (pageState);
    }

    /**
     * One unordered bulkWrite of conditionalReplace. Returns the errors of the documents refused, by index in `docs`
     * (none when all were written). Any other failure (connection, write concern) is thrown and stops the rebuild.
     */
    async function writeErrors(docs) {
        try {
            await collection.bulkWrite(docs.map(conditionalReplace), { ordered: false });
            return [];
        } catch (err) {
            if (err?.name !== "MongoBulkWriteError" || err.writeConcernError || !err.writeErrors) throw err;
            return [err.writeErrors].flat();
        }
    }

    /**
     * Writes one page. A copy newer than the row, or deleted, is kept (read before a write of the consumer). A trip
     * refused (driver without a first name, document refused by the validation) is reported and the others are still
     * written (ordered: false). Any other failure stops the rebuild.
     * @returns {Promise<{ written: string[], kept: string[], rejected: Array<{ tripId: string, reason: string }> }>}
     */
    async function writePage(rows) {
        const rejected = [];
        const documents = [];
        for (const row of rows) {
            const profile = await driver(row.driver_id);
            if (profile) documents.push(searchDocument(row, profile));
            else
                rejected.push({ tripId: row.trip_id.toString(), reason: `driver ${row.driver_id} has no first name in users` });
        }
        if (documents.length === 0) return { written: [], kept: [], rejected };

        const failed = new Set();
        const refuse = (doc, writeError) => {
            failed.add(doc);
            rejected.push({ tripId: doc._id, reason: `MongoDB error ${writeError.code}: ${writeError.errmsg}` });
        };
        const duplicates = [];
        for (const writeError of await writeErrors(documents)) {
            const doc = documents[writeError.index];
            if (writeError.code === DUPLICATE_KEY) duplicates.push(doc);
            else refuse(doc, writeError);
        }
        // A duplicate key has two causes: the copy is newer or deleted, or the consumer inserted the same new trip at
        // the same time. One more try tells them apart, as replaceTrip does: the copy now exists and the filter
        // compares the versions. Only a second duplicate key means a copy to keep.
        const kept = new Set();
        if (duplicates.length > 0) {
            for (const writeError of await writeErrors(duplicates)) {
                const doc = duplicates[writeError.index];
                if (writeError.code === DUPLICATE_KEY) kept.add(doc);
                else refuse(doc, writeError);
            }
        }
        const ids = (docs) => docs.map((doc) => doc._id);
        return {
            written: ids(documents.filter((doc) => !failed.has(doc) && !kept.has(doc))),
            kept: ids([...kept]),
            rejected,
        };
    }

    return {
        /**
         * Writes the search documents of some rows of trips, with the driver rating, as the rebuild does, and removes
         * nothing: used by the demo trips loader (lib/tripSeeder.js, issue #94).
         * @param {object[]} rows Rows of trips with TRIP_COLUMNS
         * @returns {Promise<{ written: string[], kept: string[], rejected: Array<{ tripId: string, reason: string }> }>}
         *   kept: a newer or deleted copy left as it is; rejected: not written, with the reason
         */
        writeTrips: (rows) => writePage(rows),

        /**
         * Writes every trip, then removes the other documents: trips deleted from Cassandra, and trips refused this time
         * (as if the collection had been emptied first). A document changed since the start (updatedAt, the time of the
         * event) is never removed: the consumer wrote it meanwhile, for a trip created after its page was read. A
         * failure stops before the removal: nothing is lost, and running it again finishes the rebuild.
         * @returns {Promise<{ read: number, written: number, kept: number, removed: number,
         *   rejected: Array<{ tripId: string, reason: string }> }>}
         */
        async reindex() {
            const startedAt = now();
            const keptIds = [];
            const summary = { read: 0, written: 0, kept: 0, removed: 0, rejected: [] };
            for await (const rows of tripPages()) {
                const { written, kept, rejected } = await writePage(rows);
                summary.read += rows.length;
                keptIds.push(...written, ...kept);
                summary.written += written.length;
                summary.kept += kept.length;
                summary.rejected.push(...rejected);
            }
            const { deletedCount } = await collection.deleteMany({
                _id: { $nin: keptIds },
                updatedAt: { $lt: startedAt },
            });
            summary.removed = deletedCount;
            return summary;
        },
    };
}
