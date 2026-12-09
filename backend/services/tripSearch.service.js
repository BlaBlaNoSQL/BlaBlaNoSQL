import { searchCacheKey, searchCacheModel } from "../models/searchCache.model.js";
import { SEARCH_SORTS, tripSearchQueryModel } from "../models/tripSearchQuery.model.js";
import { AppError } from "../utils/AppError.js";
import { parisDayAfter, parisTime } from "../utils/tripKeys.js";
import { withMongo } from "../utils/withMongo.js";
import { withRedis } from "../utils/withRedis.js";

/** Most results of one search, and the default. Pagination itself is still to decide (AGENTS.md §7). */
export const SEARCH_LIMIT_MAX = 50;
/** Radius of /trips/nearby when none is given, and its bound (docs/architecture/analyse-bdd.md: 10 km). */
export const NEARBY_RADIUS_KM_DEFAULT = 10;
export const NEARBY_RADIUS_KM_MAX = 50;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

const invalid = (field, message) => AppError.validation(`Invalid ${field}`, [{ field, message }]);

/**
 * The values that would make MongoDB fail (500) rather than answer: refused with 400, so that a gap in the validation
 * of the API never shows as a server error. The API still validates every parameter first.
 */
function checkSortAndLimit(sort, limit) {
    if (!SEARCH_SORTS.includes(sort)) throw invalid("sort", `Must be one of: ${SEARCH_SORTS.join(", ")}`);
    if (!Number.isInteger(limit)) throw invalid("limit", "Must be an integer");
}

function checkPoint(lat, lon, radiusKm) {
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw invalid("lat", "Must be a number from -90 to 90");
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw invalid("lon", "Must be a number from -180 to 180");
    if (!Number.isFinite(radiusKm) || radiusKm <= 0) throw invalid("radiusKm", "Must be a number > 0");
}

/**
 * The city as MongoDB receives it, in lowercase: the cache key of a search. Two cities equal once lowercased are equal
 * for the collation too, so they share an entry; any other pair keeps two entries, even when the collation would find
 * the same trips. Never cityKey: it drops letters the collation compares ("Paris Αθήνα" would share the entry of
 * "Paris").
 */
const cacheCity = (city) => city.trim().toLowerCase();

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
    /**
     * A cache that does not answer is a miss, never an error: the search goes on without it. withRedis has already
     * logged the cause (`Redis: …`) before turning it into a 503; only the step skipped is logged here.
     */
    async function readCache(key) {
        try {
            return await withRedis(() => cache.get(key));
        } catch {
            console.error(`Search cache: read of ${key} skipped`);
            return null;
        }
    }

    async function writeCache(key, items) {
        try {
            await withRedis(() => cache.set(key, items));
        } catch {
            console.error(`Search cache: write of ${key} skipped`);
        }
    }

    return {
        /**
         * Q11: trips of a route on a Paris day, filters, sort. The same criteria within 60 s are served by Redis.
         * @param {{ from: string, to: string, date: string, priceMax?: number, seatsMin?: number, minRating?: number,
         *   pets?: boolean, smoking?: boolean, luggage?: string, sort?: "departureTime" | "price" | "rating",
         *   limit?: number }} criteria `date` is "YYYY-MM-DD", Paris time
         * @returns {Promise<object[]>} Items of the contract
         * @throws {AppError} 400 for an unknown sort or a limit that is not an integer; 503 when MongoDB is down (the
         *   caller may fall back on Cassandra, Q10)
         */
        async search({ from, to, date, sort = "departureTime", limit = SEARCH_LIMIT_MAX, ...filters }) {
            checkSortAndLimit(sort, limit);
            const bounded = clamp(limit, 1, SEARCH_LIMIT_MAX);
            const key = searchCacheKey({ ...filters, from: cacheCity(from), to: cacheCity(to), date, sort, limit: bounded });
            const cached = await readCache(key);
            if (cached) return cached;

            const range = departureRange(date, now());
            // filters first: the values computed here always win
            const docs = await withMongo(() =>
                query.findByRoute({ ...filters, from: from.trim(), to: to.trim(), sort, limit: bounded, ...range }),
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
         * @throws {AppError} 400 for a point out of bounds, a radius that is not a number > 0, an unknown sort or a limit
         *   that is not an integer; 503 when MongoDB is down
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
            checkPoint(lat, lon, radiusKm);
            checkSortAndLimit(sort, limit);
            const docs = await withMongo(() =>
                query.findNearby({
                    ...filters,
                    lat,
                    lon,
                    radiusKm: Math.min(radiusKm, NEARBY_RADIUS_KM_MAX),
                    sort,
                    limit: clamp(limit, 1, SEARCH_LIMIT_MAX),
                    ...departureRange(date, now()),
                }),
            );
            return docs.map((doc) => ({ ...toItem(doc), distanceKm: Math.round(doc.distanceMeters / 10) / 100 }));
        },
    };
}

export const tripSearchService = createTripSearchService();
