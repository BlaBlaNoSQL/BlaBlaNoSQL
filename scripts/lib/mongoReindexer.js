import cassandra from "cassandra-driver";
import { toSearchDocument } from "./tripSeeder.js";

const { consistencies } = cassandra.types;

/** Reads of the reference rows (docs/bases/cassandra.md, "Cohérence"). */
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };

/** Trips read from Cassandra, and written to MongoDB, per round trip. */
export const PAGE_SIZE = 500;

/** Columns toSearchDocument reads. */
const TRIP_COLUMNS = [
    "trip_id",
    "driver_id",
    "origin_city",
    "origin_lat",
    "origin_lon",
    "destination_city",
    "destination_lat",
    "destination_lon",
    "departure_time",
    "price",
    "seats_total",
    "seats_left",
    "status",
    "pets",
    "smoking",
    "luggage",
    "created_at",
];
// Whole table, page by page (token ranges): a maintenance read, never a query of the API. No WHERE, so no ALLOW FILTERING.
const SELECT_ALL_TRIPS = `SELECT ${TRIP_COLUMNS.join(", ")} FROM trips`;
const SELECT_DRIVER = "SELECT first_name FROM users WHERE user_id = ?";

/**
 * Rebuilds the MongoDB search copy from Cassandra (issue #19): empties trips_search, then writes back one document per
 * row of trips, built by toSearchDocument like the demo trips. Usage: docs/bases/mongodb.md, "Reconstruire la copie".
 * @param {{ client: { execute: Function }, collection: { deleteMany: Function, bulkWrite: Function } }} deps
 *   Cassandra client and MongoDB trips_search collection; replaced in tests
 */
export function createMongoReindexer({ client, collection }) {
    const driverNames = new Map();

    /** First name of a driver, read once per driver; null when the profile is missing or has no first name. */
    async function driverName(driverId) {
        const key = driverId.toString();
        if (!driverNames.has(key)) {
            const row = (await client.execute(SELECT_DRIVER, [driverId], QUORUM)).first();
            driverNames.set(key, row?.first_name || null);
        }
        return driverNames.get(key);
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
     * Writes one page. A trip refused (driver without a first name, document refused by the validation) is reported
     * and the others are still written (ordered: false). Any other failure stops the rebuild.
     * @returns {Promise<{ written: number, rejected: Array<{ tripId: string, reason: string }> }>}
     */
    async function writePage(rows) {
        const rejected = [];
        const documents = [];
        for (const row of rows) {
            const name = await driverName(row.driver_id);
            if (name) documents.push(toSearchDocument(row, name));
            else
                rejected.push({ tripId: row.trip_id.toString(), reason: `driver ${row.driver_id} has no first name in users` });
        }
        if (documents.length === 0) return { written: 0, rejected };

        // replaceOne with upsert rather than insertOne: a document written meanwhile by the consumer is replaced, not a
        // duplicate key error.
        const operations = documents.map((doc) => ({
            replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
        }));
        try {
            await collection.bulkWrite(operations, { ordered: false });
            return { written: documents.length, rejected };
        } catch (err) {
            if (err?.name !== "MongoBulkWriteError" || err.writeConcernError || !err.writeErrors) throw err;
            const writeErrors = [err.writeErrors].flat();
            for (const writeError of writeErrors) {
                rejected.push({
                    tripId: documents[writeError.index]._id,
                    reason: `MongoDB error ${writeError.code}: ${writeError.errmsg}`,
                });
            }
            return { written: documents.length - writeErrors.length, rejected };
        }
    }

    return {
        /**
         * Empties trips_search, then rebuilds it. Replayable: a rebuild that stopped half way is finished by running it
         * again.
         * @returns {Promise<{ removed: number, read: number, written: number, rejected: Array<{ tripId: string, reason: string }> }>}
         */
        async reindex() {
            const { deletedCount } = await collection.deleteMany({});
            const summary = { removed: deletedCount, read: 0, written: 0, rejected: [] };
            for await (const rows of tripPages()) {
                const { written, rejected } = await writePage(rows);
                summary.read += rows.length;
                summary.written += written;
                summary.rejected.push(...rejected);
            }
            return summary;
        },
    };
}
