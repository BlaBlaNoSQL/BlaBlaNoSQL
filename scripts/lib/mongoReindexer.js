import cassandra from "cassandra-driver";
import { toSearchDocument, TRIP_COLUMNS } from "./tripSeeder.js";

const { consistencies } = cassandra.types;

/** Reads of the reference rows (docs/bases/cassandra.md, "Cohérence"). */
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };

/** Trips read from Cassandra, and written to MongoDB, per round trip. */
export const PAGE_SIZE = 500;

// Whole table, page by page (token ranges): a maintenance read, never a query of the API. No WHERE, so no ALLOW FILTERING.
// Same columns as the seeder (TRIP_COLUMNS): a column toSearchDocument starts reading cannot be forgotten here.
const SELECT_ALL_TRIPS = `SELECT ${TRIP_COLUMNS.join(", ")} FROM trips`;
const SELECT_DRIVER = "SELECT first_name FROM users WHERE user_id = ?";

/**
 * Rebuilds the MongoDB search copy from Cassandra (issue #19): writes one document per row of trips, built by
 * toSearchDocument like the demo trips, then removes the documents of trips no longer written. The end state is the one
 * of emptying the collection and rebuilding it, without a window where the search is empty, and nothing is removed
 * when the read fails. Usage: docs/bases/mongodb.md, "Reconstruire la copie".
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
     * @returns {Promise<{ written: string[], rejected: Array<{ tripId: string, reason: string }> }>} ids written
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
        if (documents.length === 0) return { written: [], rejected };

        // replaceOne with upsert: the document of a trip is replaced if it is there, created otherwise. A document written
        // by the consumer after the page was read is replaced by an older state: hence the rule of running the rebuild
        // with the consumer stopped.
        const operations = documents.map((doc) => ({
            replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
        }));
        try {
            await collection.bulkWrite(operations, { ordered: false });
            return { written: documents.map((doc) => doc._id), rejected };
        } catch (err) {
            if (err?.name !== "MongoBulkWriteError" || err.writeConcernError || !err.writeErrors) throw err;
            const failed = new Set();
            for (const writeError of [err.writeErrors].flat()) {
                failed.add(writeError.index);
                rejected.push({
                    tripId: documents[writeError.index]._id,
                    reason: `MongoDB error ${writeError.code}: ${writeError.errmsg}`,
                });
            }
            return { written: documents.filter((_, i) => !failed.has(i)).map((doc) => doc._id), rejected };
        }
    }

    return {
        /**
         * Writes every trip, then removes the other documents: trips deleted from Cassandra, and trips refused this time
         * (as if the collection had been emptied first). A failure stops before the removal: nothing is lost, and
         * running it again finishes the rebuild.
         * @returns {Promise<{ read: number, written: number, removed: number, rejected: Array<{ tripId: string, reason: string }> }>}
         */
        async reindex() {
            const writtenIds = [];
            const summary = { read: 0, written: 0, removed: 0, rejected: [] };
            for await (const rows of tripPages()) {
                const { written, rejected } = await writePage(rows);
                summary.read += rows.length;
                writtenIds.push(...written);
                summary.rejected.push(...rejected);
            }
            summary.written = writtenIds.length;
            const { deletedCount } = await collection.deleteMany({ _id: { $nin: writtenIds } });
            summary.removed = deletedCount;
            return summary;
        },
    };
}
