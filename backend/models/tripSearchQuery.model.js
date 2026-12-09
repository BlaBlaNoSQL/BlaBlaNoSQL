import { mongoDb } from "../config/mongodb.js";
import { MongoUnavailableError } from "../utils/withMongo.js";
import { TRIPS_SEARCH } from "./tripSearch.model.js";

/**
 * Collation of the route index (route_departure_price, database/mongodb/trips-search.js): French, case, accents,
 * spaces and punctuation ignored, so "saint etienne" finds "Saint-Étienne". A query uses that index for the cities only
 * with this same collation.
 */
export const CITY_COLLATION = Object.freeze({ locale: "fr", strength: 1, alternate: "shifted" });

/** Only the fields a search result shows: never `version` nor `updatedAt`. */
const PROJECTION = Object.freeze({
    origin: 1,
    destination: 1,
    departureTime: 1,
    price: 1,
    seatsTotal: 1,
    seatsLeft: 1,
    status: 1,
    driver: 1,
    options: 1,
});

/**
 * Sort orders of the contract. departureTime then price is the order of the route index after the cities: Q11 needs no
 * sort in memory. The others end on departureTime then _id, so that equal values always come in the same order.
 */
const SORTS = Object.freeze({
    departureTime: { departureTime: 1, price: 1 },
    price: { price: 1, departureTime: 1, _id: 1 },
    rating: { "driver.rating": -1, departureTime: 1, _id: 1 },
});

/** Sort names of the contract, in the order of the documentation. */
export const SEARCH_SORTS = Object.freeze(Object.keys(SORTS));

/**
 * Filter shared by Q11 and Q12, built field by field from validated values, never from an object of the request
 * (docs/bases/securite.md, §3). Only trips still open to booking: `planned`, which also leaves out `deleted` copies.
 * Departure from `after` included to `before` excluded.
 * @param {{ after: Date, before?: Date, priceMax?: number, seatsMin?: number, minRating?: number, pets?: boolean,
 *   smoking?: boolean, luggage?: string }} criteria
 */
export function searchFilter({ after, before, priceMax, seatsMin, minRating, pets, smoking, luggage }) {
    const filter = { status: "planned", departureTime: before ? { $gte: after, $lt: before } : { $gte: after } };
    if (priceMax !== undefined) filter.price = { $lte: priceMax };
    if (seatsMin !== undefined) filter.seatsLeft = { $gte: seatsMin };
    // a driver with no review (rating null) never passes a minimum rating
    if (minRating !== undefined) filter["driver.rating"] = { $gte: minRating };
    if (pets !== undefined) filter["options.pets"] = pets;
    if (smoking !== undefined) filter["options.smoking"] = smoking;
    if (luggage !== undefined) filter["options.luggage"] = luggage;
    return filter;
}

/**
 * Reads of trips_search for the search (docs/bases/requetes.md, Q11 and Q12). Writes are in tripSearch.model.js.
 * @param {() => import("mongodb").Db | undefined} getDb Read at call time
 */
export function createTripSearchQueryModel(getDb) {
    function collection() {
        const db = getDb();
        if (!db) throw new MongoUnavailableError();
        return db.collection(TRIPS_SEARCH);
    }

    return {
        /**
         * Q11: trips of one route (index route_departure_price, same collation), filters of searchFilter.
         * @param {{ from: string, to: string, sort: keyof SORTS, limit: number } & Parameters<typeof searchFilter>[0]} criteria
         * @returns {Promise<object[]>} Documents of trips_search, projected
         */
        async findByRoute({ from, to, sort, limit, ...criteria }) {
            const filter = { "origin.city": from, "destination.city": to, ...searchFilter(criteria) };
            return collection()
                .find(filter, { projection: PROJECTION, sort: SORTS[sort], limit, collation: CITY_COLLATION })
                .toArray();
        },

        /**
         * Q12: trips leaving within radiusKm of a point ($geoNear on origin_location_2dsphere), filters of
         * searchFilter, then sorted and cut. Each document carries `distanceMeters`.
         * @param {{ lat: number, lon: number, radiusKm: number, sort: keyof SORTS, limit: number }
         *   & Parameters<typeof searchFilter>[0]} criteria
         */
        async findNearby({ lat, lon, radiusKm, sort, limit, ...criteria }) {
            return collection()
                .aggregate([
                    {
                        $geoNear: {
                            near: { type: "Point", coordinates: [lon, lat] },
                            key: "origin.location",
                            distanceField: "distanceMeters",
                            maxDistance: radiusKm * 1000,
                            spherical: true,
                            query: searchFilter(criteria),
                        },
                    },
                    { $sort: SORTS[sort] },
                    { $limit: limit },
                    { $project: { ...PROJECTION, distanceMeters: 1 } },
                ])
                .toArray();
        },
    };
}

export const tripSearchQueryModel = createTripSearchQueryModel(() => mongoDb);
