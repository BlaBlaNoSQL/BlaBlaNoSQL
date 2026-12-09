import { mongoDb } from "../config/mongodb.js";

/** Search copy of the trips (docs/bases/mongodb.md). Written only by the trip-indexer consumer and the reindex script. */
export const TRIPS_SEARCH = "trips_search";

/** Status of a deleted trip: its copy is kept, with its version, so that a late event cannot bring it back. */
export const DELETED_STATUS = "deleted";

const DUPLICATE_KEY = 11000;
const DOCUMENT_VALIDATION_FAILURE = 121;

/**
 * True for a write refused by the $jsonSchema validation of trips_search: the document itself is wrong, writing it
 * again gives the same refusal.
 * @param {unknown} err
 */
export function isRefusedByValidation(err) {
    return err?.code === DOCUMENT_VALIDATION_FAILURE;
}

/**
 * The copy of a trip, as long as it is not newer than `version`. An event of version v describes the state after the
 * write v, so an equal version is applied too: two events may carry the same version (a replayed step that reads v
 * again, docs/bases/redis.md), and applying the same state again changes nothing. A copy without version (written
 * before the field existed) counts as 0: $not also matches a missing field, where { $lte } would not.
 * @param {string} tripId uuid, already checked
 * @param {number} version integer, already checked
 */
function notNewerThan(tripId, version) {
    return { _id: tripId, version: { $not: { $gt: version } } };
}

// liveNotNewerThan and replaceKeepingNewerRating are copied in scripts/lib/mongoReindexer.js (conditionalReplace), so
// that the rebuild writes like the consumer: change both copies together.

/**
 * The live copy of a trip, as long as it is not newer than `version`. A deleted copy is never written again, whatever
 * the version of the event: a trip_id is never reused, and a trip.updated published after the deletion by another
 * instance of the API must not bring the trip back.
 */
function liveNotNewerThan(tripId, version) {
    return { ...notNewerThan(tripId, version), status: { $ne: DELETED_STATUS } };
}

/**
 * Update pipeline that turns the copy into `document`, except the driver rating (`rating`, `ratingCount`), kept when
 * the copy counts more reviews of the same driver: a trip.updated may carry a rating read before a review.created
 * already applied. The rest of `driver` (name) comes from the event. Values go through $literal, so that a text
 * starting with `$` is never read as a field path.
 * @param {{ driver: { id: string, ratingCount: number } }} document
 */
function replaceKeepingNewerRating(document) {
    const newerRating = {
        $and: [
            { $eq: ["$driver.id", { $literal: document.driver.id }] },
            { $gt: ["$driver.ratingCount", { $literal: document.driver.ratingCount }] },
        ],
    };
    const copyRating = { rating: "$driver.rating", ratingCount: "$driver.ratingCount" };
    const driver = {
        $mergeObjects: [{ $literal: document.driver }, { $cond: { if: newerRating, then: copyRating, else: {} } }],
    };
    return [{ $replaceWith: { $mergeObjects: [{ $literal: document }, { driver }] } }];
}

/** Collection options database/mongodb/trips-search.js gives: the validation must know `version`. */
const knowsVersion = (info) => Boolean(info?.options?.validator?.$jsonSchema?.properties?.version);

/**
 * Writes of the trip-indexer consumer into trips_search. Each one applies only to a copy that is not newer than the
 * event, so that a late or out of order event changes nothing, and a replayed one writes the same state again.
 * Filters are built field by field from checked values.
 * @param {() => import("mongodb").Db | undefined} getDb Read at call time
 */
export function createTripSearchModel(getDb) {
    function db() {
        const database = getDb();
        if (!database) throw new Error("MongoDB is not connected: call connectMongodb first");
        return database;
    }

    function collection() {
        return db().collection(TRIPS_SEARCH);
    }

    async function replaceIfOlder(document) {
        await collection().updateOne(liveNotNewerThan(document._id, document.version), replaceKeepingNewerRating(document), {
            upsert: true,
        });
    }

    return {
        /**
         * Fails unless trips_search exists with the validation of database/mongodb/trips-search.js, `version`
         * included. Without it, every write of a trip would be refused (code 121) then acknowledged, so lost; and a
         * missing collection would be created by the first upsert, with no validation at all.
         * @throws {Error} with the script to run
         */
        async checkValidation() {
            const [info] = await db().listCollections({ name: TRIPS_SEARCH }, { nameOnly: false }).toArray();
            if (!info) throw new Error(`collection ${TRIPS_SEARCH} missing: run database/mongodb/trips-search.js first`);
            if (!knowsVersion(info)) {
                throw new Error(
                    `the validation of ${TRIPS_SEARCH} does not know version: run database/mongodb/trips-search.js again`,
                );
            }
        },

        /**
         * Writes the whole copy of a trip (trip.created, trip.updated): replaced unless newer or deleted, created if
         * missing, the driver rating of the copy kept when it counts more reviews of the same driver. When the copy is newer or deleted,
         * the filter matches nothing, the upsert tries to insert the same _id and MongoDB refuses it (duplicate key).
         * @param {object} document Full document of trips_search, with `_id`, `version` and `driver.ratingCount`
         * @returns {Promise<boolean>} false when the copy was newer or deleted
         * @throws the MongoDB error otherwise; see isRefusedByValidation
         */
        async replaceTrip(document) {
            try {
                await replaceIfOlder(document);
                return true;
            } catch (err) {
                if (err?.code !== DUPLICATE_KEY) throw err;
            }
            // Same refusal when two consumers insert a new trip at the same time: one more try tells the two cases
            // apart, the copy now exists and the filter compares the versions.
            try {
                await replaceIfOlder(document);
                return true;
            } catch (err) {
                if (err?.code !== DUPLICATE_KEY) throw err;
                return false;
            }
        },

        /**
         * Seats left after a booking or a cancellation. No upsert: a partial document would be refused by the
         * validation, and a trip missing from the copy is recovered by the reindex script.
         * @param {string} tripId
         * @param {{ seatsLeft: number, version: number, updatedAt: Date }} change
         * @returns {Promise<boolean>} false when the copy is missing, newer or deleted
         */
        async updateSeats(tripId, { seatsLeft, version, updatedAt }) {
            const result = await collection().updateOne(liveNotNewerThan(tripId, version), {
                $set: { seatsLeft, version, updatedAt },
            });
            return result.matchedCount === 1;
        },

        /**
         * Marks the copy of a deleted trip, which keeps its version: a trip.updated still on its way is then older,
         * and ignored, instead of bringing the trip back. Searches exclude this status.
         * @param {string} tripId
         * @param {{ version: number, updatedAt: Date }} change
         * @returns {Promise<boolean>} false when the copy is missing or newer
         */
        async markDeleted(tripId, { version, updatedAt }) {
            const result = await collection().updateOne(notNewerThan(tripId, version), {
                $set: { status: DELETED_STATUS, version, updatedAt },
            });
            return result.matchedCount === 1;
        },

        /**
         * Rating of a driver in all of their trips (index driver_id). ratingCount only grows: a copy that already
         * counts as many reviews or more is left as it is.
         * @param {string} driverId
         * @param {{ rating: number, ratingCount: number }} change
         * @returns {Promise<number>} Copies updated
         */
        async updateDriverRating(driverId, { rating, ratingCount }) {
            const result = await collection().updateMany(
                { "driver.id": driverId, "driver.ratingCount": { $lt: ratingCount } },
                { $set: { "driver.rating": rating, "driver.ratingCount": ratingCount } },
            );
            return result.modifiedCount;
        },
    };
}

export const tripSearchModel = createTripSearchModel(() => mongoDb);
