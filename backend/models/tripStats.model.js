import { mongoDb } from "../config/mongodb.js";
import { MongoUnavailableError } from "../utils/withMongo.js";
import { DELETED_STATUS, TRIPS_SEARCH } from "./tripSearch.model.js";

/**
 * Statistics may lag a few seconds behind (docs/architecture/analyse-bdd.md, section 9): they are read from a secondary
 * when the replica set has one, from the primary otherwise (the single node rs0 of the project).
 */
const STATS_READ = Object.freeze({ readPreference: "secondaryPreferred" });

/**
 * Seats offered and seats taken, summed over a group of trips: the occupancy rate of the group is taken / offered, so a
 * 4-seat trip weighs more than a 1-seat one. Same formula as 1 - seatsLeft / seatsTotal, on the totals.
 */
const SEAT_SUMS = Object.freeze({
    seatsOffered: { $sum: "$seatsTotal" },
    seatsTaken: { $sum: { $subtract: ["$seatsTotal", "$seatsLeft"] } },
});

/** Rounded figures of a group: average price to the cent, occupancy rate between 0 and 1 to 3 decimals. */
const FIGURES = Object.freeze({
    tripCount: 1,
    avgPrice: { $round: ["$avgPrice", 2] },
    // seatsTotal >= 1 (validation of trips_search), so seatsOffered is never 0
    occupancyRate: { $round: [{ $divide: ["$seatsTaken", "$seatsOffered"] }, 3] },
});

/**
 * Pipeline of the routes with the most trips leaving in [from, to) (Q26). Its $match starts with the departure range:
 * index departure_seats ({ departureTime: 1, seatsLeft: 1 }); the status is checked on the documents the index found.
 * Sorted by number of trips, then by cities so that equal counts always come in the same order.
 * @param {{ from: Date, to: Date, limit: number }} criteria already checked
 */
export function routeStatsPipeline({ from, to, limit }) {
    return [
        { $match: { departureTime: { $gte: from, $lt: to }, status: { $ne: DELETED_STATUS } } },
        {
            $group: {
                _id: { originCity: "$origin.city", destinationCity: "$destination.city" },
                tripCount: { $sum: 1 },
                avgPrice: { $avg: "$price" },
                ...SEAT_SUMS,
            },
        },
        { $sort: { tripCount: -1, "_id.originCity": 1, "_id.destinationCity": 1 } },
        { $limit: limit },
        { $project: { _id: 0, originCity: "$_id.originCity", destinationCity: "$_id.destinationCity", ...FIGURES } },
    ];
}

/**
 * Pipeline of the figures of one driver over all their trips not deleted (Q28). Its $match starts with driver.id: index
 * driver_id. The rating is the one of the copy counting the most reviews: review.created updates every trip of the
 * driver, but a copy may still be behind (docs/bases/mongodb.md, "Le consommateur trip-indexer").
 * @param {string} driverId uuid in lowercase, already checked
 */
export function driverStatsPipeline(driverId) {
    return [
        { $match: { "driver.id": driverId, status: { $ne: DELETED_STATUS } } },
        {
            $group: {
                _id: "$driver.id",
                tripCount: { $sum: 1 },
                avgPrice: { $avg: "$price" },
                ...SEAT_SUMS,
                rating: {
                    $top: {
                        sortBy: { "driver.ratingCount": -1 },
                        output: { rating: "$driver.rating", ratingCount: "$driver.ratingCount" },
                    },
                },
            },
        },
        {
            $project: {
                _id: 0,
                driverId: "$_id",
                ...FIGURES,
                rating: "$rating.rating",
                ratingCount: "$rating.ratingCount",
            },
        },
    ];
}

/**
 * Aggregations of trips_search for the statistics (docs/bases/requetes.md, Q26 and Q28). Read only: the copy is
 * written by tripSearch.model.js.
 * @param {() => import("mongodb").Db | undefined} getDb Read at call time
 */
export function createTripStatsModel(getDb) {
    function collection() {
        const db = getDb();
        if (!db) throw new MongoUnavailableError();
        return db.collection(TRIPS_SEARCH);
    }

    return {
        /**
         * Q26: routes with the most trips leaving in [from, to).
         * @param {{ from: Date, to: Date, limit: number }} criteria
         * @returns {Promise<{ originCity: string, destinationCity: string, tripCount: number, avgPrice: number,
         *   occupancyRate: number }[]>}
         */
        async routeStats(criteria) {
            return collection().aggregate(routeStatsPipeline(criteria), STATS_READ).toArray();
        },

        /**
         * Q28: figures of one driver.
         * @param {string} driverId
         * @returns {Promise<{ driverId: string, tripCount: number, avgPrice: number, occupancyRate: number,
         *   rating: number | null, ratingCount: number } | null>} null when the driver has no trip in the copy
         */
        async driverStats(driverId) {
            const [stats] = await collection().aggregate(driverStatsPipeline(driverId), STATS_READ).toArray();
            return stats ?? null;
        },
    };
}

export const tripStatsModel = createTripStatsModel(() => mongoDb);
