import { tripStatsModel } from "../models/tripStats.model.js";
import { AppError } from "../utils/AppError.js";
import { isIsoDateTime } from "../utils/isIsoDateTime.js";
import { isUuid } from "../utils/isUuid.js";
import { parisDayAfter, parisTime } from "../utils/tripKeys.js";
import { withMongo } from "../utils/withMongo.js";

/** Most routes of one answer, and the default number. */
export const STATS_LIMIT_MAX = 50;
export const STATS_LIMIT_DEFAULT = 10;
/** Period of /stats/routes without `from`: the 365 days before `to`. */
export const STATS_PERIOD_DAYS_DEFAULT = 365;
/** Longest period: the index range scanned by Q26 stays bounded whatever the request. */
export const STATS_PERIOD_DAYS_MAX = 366;

const DAY_MS = 24 * 60 * 60 * 1000;
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

const invalid = (field, message) => AppError.validation(`Invalid ${field}`, [{ field, message }]);

/** Start of a Paris day, or a 400 for a day that does not exist ("2027-02-30"). */
function parisMidnight(day, field) {
    try {
        return parisTime(day, "00:00");
    } catch {
        throw invalid(field, "Must be a date that exists");
    }
}

/**
 * Instant of a bound of the period. A date-time is taken as written (with its time zone). A bare date is a Paris day:
 * `from` starts at its midnight, `to` ends at the next midnight, so that `to=2026-12-31` includes that day.
 * @param {string} value
 * @param {"from" | "to"} field
 */
function toInstant(value, field) {
    if (isIsoDateTime(value)) return new Date(value);
    if (typeof value !== "string" || !BARE_DATE.test(value)) {
        throw invalid(field, "Must be an ISO 8601 date (YYYY-MM-DD) or date-time with a time zone");
    }
    const start = parisMidnight(value, field);
    return field === "from" ? start : parisTime(parisDayAfter(start, 1), "00:00");
}

/** Departures in [from, to): `to` is now by default, `from` 365 days before `to`; 366 days at most. */
function period(from, to, now) {
    const end = to === undefined ? now : toInstant(to, "to");
    const start = from === undefined ? new Date(end.getTime() - STATS_PERIOD_DAYS_DEFAULT * DAY_MS) : toInstant(from, "from");
    if (start >= end) throw invalid("from", "Must be before to");
    if (end - start > STATS_PERIOD_DAYS_MAX * DAY_MS) {
        throw invalid("from", `The period must not exceed ${STATS_PERIOD_DAYS_MAX} days`);
    }
    return { from: start, to: end };
}

/** Figures of a driver with no trip in the copy: no average, rather than a 0 that would read as a free trip. */
const noTrip = (driverId) => ({ driverId, tripCount: 0, avgPrice: null, occupancyRate: null, rating: null, ratingCount: 0 });

/**
 * Statistics computed by aggregation on MongoDB trips_search (Q26 and Q28 of docs/bases/requetes.md). Trips deleted are
 * left out. The API validates its parameters first; the checks here keep a bad value from reaching MongoDB.
 * @param {{ stats?: typeof tripStatsModel, now?: () => Date }} [deps]
 */
export function createTripStatsService({ stats = tripStatsModel, now = () => new Date() } = {}) {
    return {
        /**
         * Q26: routes with the most trips leaving in the period, with their average price and occupancy rate.
         * No personal data in the answer.
         * @param {{ from?: string, to?: string, limit?: number }} [criteria] `from`, `to`: ISO 8601 date or date-time
         * @returns {Promise<{ originCity: string, destinationCity: string, tripCount: number, avgPrice: number,
         *   occupancyRate: number }[]>} Items of the contract, most trips first
         * @throws {AppError} 400 for a bad date, `from` not before `to`, a period over 366 days or a limit that is not
         *   an integer; 503 when MongoDB is down
         */
        async routeStats({ from, to, limit = STATS_LIMIT_DEFAULT } = {}) {
            if (!Number.isInteger(limit)) throw invalid("limit", "Must be an integer");
            const range = period(from, to, now());
            const bounded = Math.min(Math.max(limit, 1), STATS_LIMIT_MAX);
            return withMongo(() => stats.routeStats({ ...range, limit: bounded }));
        },

        /**
         * Q28: number of trips, average price, occupancy rate and rating of one driver, over all their trips not
         * deleted. A driver with no trip gets a count of 0 and no average: the service does not tell an unknown user
         * from a user who never drove (users is in Cassandra).
         * @param {string} driverId uuid
         * @throws {AppError} 400 for an id that is not a uuid; 503 when MongoDB is down
         */
        async driverStats(driverId) {
            if (!isUuid(driverId)) throw invalid("driverId", "Must be a uuid");
            // ids are written in lowercase in trips_search (docs/bases/mongodb.md)
            const id = driverId.toLowerCase();
            const figures = await withMongo(() => stats.driverStats(id));
            return figures ?? noTrip(id);
        },
    };
}

export const tripStatsService = createTripStatsService();
