import { searchCacheKey, searchCacheModel } from "../models/searchCache.model.js";
import { tripSearchQueryModel } from "../models/tripSearchQuery.model.js";
import { cityKey, parisDayAfter, parisTime } from "../utils/tripKeys.js";
import { withMongo } from "../utils/withMongo.js";
import { withRedis } from "../utils/withRedis.js";

/** Most results of one search, and the default. Pagination itself is still to decide (AGENTS.md §7). */
export const SEARCH_LIMIT_MAX = 50;
/** Radius of /trips/nearby when none is given, and its bound (docs/architecture/analyse-bdd.md: 10 km). */
export const NEARBY_RADIUS_KM_DEFAULT = 10;
export const NEARBY_RADIUS_KM_MAX = 50;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/** Start of a Paris day and start of the next one: departures searched in [start, end). */
function parisDayBounds(date) {
    const start = parisTime(date, "00:00");
    return { start, end: parisTime(parisDayAfter(start, 1), "00:00") };
}

/** Departures from max(start of the day, now): a search on today's date never offers a trip already gone. */
function departureRange(date, now) {
    if (!date) return { after: now };
    const { start, end } = parisDayBounds(date);
    return { after: start > now ? start : now, before: end };
}

const toPlace = ({ city, location }) => ({ city, lat: location.coordinates[1], lon: location.coordinates[0] });

/** A document of trips_search in the shape of the contract (docs/api/api-rest.md, "Recherche"). */
function toItem(doc) {
    const { pets = null, smoking = null, luggage = null } = doc.options ?? {};
    const { id, name, rating, ratingCount } = doc.driver;
    return {
        id: doc._id,
        origin: toPlace(doc.origin),
        destination: toPlace(doc.destination),
        departureTime: doc.departureTime.toISOString(),
        price: doc.price,
        seatsTotal: doc.seatsTotal,
        seatsLeft: doc.seatsLeft,
        status: doc.status,
        driver: { id, name, rating, ratingCount },
        options: { pets, smoking, luggage },
    };
}

/**
 * Search of trips on MongoDB trips_search (Q11, Q12 of docs/bases/requetes.md), Q11 results kept 60 s in Redis.
 * Inputs are already validated by the API (types, bounds); only limit and radius are clamped here again.
 * @param {{ query?: typeof tripSearchQueryModel, cache?: typeof searchCacheModel, now?: () => Date }} [deps]
 */
export function createTripSearchService({
    query = tripSearchQueryModel,
    cache = searchCacheModel,
    now = () => new Date(),
} = {}) {
    /** A cache that does not answer is a miss, never an error: the search goes on without it (logged). */
    async function readCache(key) {
        try {
            return await withRedis(() => cache.get(key));
        } catch (err) {
            console.error(`Search cache: read of ${key} skipped: ${err.message}`);
            return null;
        }
    }

    async function writeCache(key, items) {
        try {
            await withRedis(() => cache.set(key, items));
        } catch (err) {
            console.error(`Search cache: write of ${key} skipped: ${err.message}`);
        }
    }

    return {
        /**
         * Q11: trips of a route on a Paris day, filters, sort. The same criteria within 60 s are served by Redis.
         * @param {{ from: string, to: string, date: string, priceMax?: number, seatsMin?: number, minRating?: number,
         *   pets?: boolean, smoking?: boolean, luggage?: string, sort?: "departureTime" | "price" | "rating",
         *   limit?: number }} criteria `date` is "YYYY-MM-DD", Paris time
         * @returns {Promise<object[]>} Items of the contract
         * @throws {AppError} 503 when MongoDB is down (the caller may fall back on Cassandra, Q10)
         */
        async search({ from, to, date, sort = "departureTime", limit = SEARCH_LIMIT_MAX, ...filters }) {
            const bounded = clamp(limit, 1, SEARCH_LIMIT_MAX);
            // cities by their key: "Limoges" and "limoges" give the same results (collation), so the same entry
            const key = searchCacheKey({ ...filters, from: cityKey(from), to: cityKey(to), date, sort, limit: bounded });
            const cached = await readCache(key);
            if (cached) return cached;

            const range = departureRange(date, now());
            const docs = await withMongo(() =>
                query.findByRoute({ from: from.trim(), to: to.trim(), sort, limit: bounded, ...range, ...filters }),
            );
            const items = docs.map(toItem);
            await writeCache(key, items);
            return items;
        },

        /**
         * Q12: trips leaving around a point, filters, sort; each item gets `distanceKm`. Not cached: a position
         * almost never comes twice.
         * @param {{ lat: number, lon: number, radiusKm?: number, date?: string, priceMax?: number, seatsMin?: number,
         *   minRating?: number, pets?: boolean, smoking?: boolean, luggage?: string,
         *   sort?: "departureTime" | "price" | "rating", limit?: number }} criteria
         * @throws {AppError} 503 when MongoDB is down
         */
        async nearby({
            lat,
            lon,
            radiusKm = NEARBY_RADIUS_KM_DEFAULT,
            date,
            sort = "departureTime",
            limit = SEARCH_LIMIT_MAX,
            ...filters
        }) {
            const docs = await withMongo(() =>
                query.findNearby({
                    lat,
                    lon,
                    radiusKm: Math.min(radiusKm, NEARBY_RADIUS_KM_MAX),
                    sort,
                    limit: clamp(limit, 1, SEARCH_LIMIT_MAX),
                    ...departureRange(date, now()),
                    ...filters,
                }),
            );
            return docs.map((doc) => ({ ...toItem(doc), distanceKm: Math.round(doc.distanceMeters / 10) / 100 }));
        },
    };
}

export const tripSearchService = createTripSearchService();
