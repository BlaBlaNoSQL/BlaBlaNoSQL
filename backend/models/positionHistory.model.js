import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { isIsoDateTime } from "../utils/isIsoDateTime.js";
import { isUuid } from "../utils/isUuid.js";

const { consistencies, LocalDate, Uuid } = cassandra.types;

/** Positions are written and read at ONE (docs/architecture/architecture.md): a lost point is replaced by the next one. */
const AT_ONE = { prepare: true, consistency: consistencies.one };

/** Most points accepted in one call to saveMany: bounds the writes in flight for one request. */
export const MAX_POSITIONS_PER_BATCH = 100;

/**
 * Most UTC days one replay may cover (one query per day), counted by countReplayDays: the validation middleware refuses a
 * longer range with 400 before calling, using that same function.
 */
export const MAX_REPLAY_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

const INSERT_POSITION = "INSERT INTO positions_by_trip (trip_id, day, ts, lat, lon, speed) VALUES (?, ?, ?, ?, ?, ?)";
const SELECT_RANGE =
    "SELECT ts, lat, lon, speed FROM positions_by_trip WHERE trip_id = ? AND day = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC";

/** Partition day of a point: its UTC date, never the local one, so that every API instance picks the same partition. */
const utcDay = (date) => LocalDate.fromString(date.toISOString().slice(0, 10));

/**
 * Parses a time that names one instant whatever the server's time zone (utils/isIsoDateTime.js): a local time would put
 * the point in another partition on an instance in another zone. A malformed one is a bug of the caller (validated
 * upstream), hence a plain Error.
 */
function toDate(value, name) {
    if (!isIsoDateTime(value)) throw new Error(`${name} must be an ISO 8601 date-time with a time zone`);
    return new Date(value);
}

/** Index of the UTC day of a time, counted from 1970-01-01 (negative before). */
const dayIndex = (date) => Math.floor(date.getTime() / DAY_MS);

/** Checks a point before any write: a missing coordinate would be stored empty and replayed as null. */
function checkPoint({ lat, lon, speed }) {
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new Error("lat must be a number between -90 and 90");
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw new Error("lon must be a number between -180 and 180");
    if (speed != null && (!Number.isFinite(speed) || speed < 0)) throw new Error("speed must be a number >= 0 or absent");
}

/**
 * Number of UTC days a replay from `from` to `to` covers, that is the number of queries it costs: 0 when `from` is
 * after `to`. A range shorter than 7 x 24 h can cover 8 days (from noon to midnight a week later). Computed without
 * listing the days, so that any range costs the same. Shared by findRange and the validation middleware of
 * GET /trips/:id/positions, so that both apply the same rule.
 * @param {string} from ISO 8601 date-time with a time zone
 * @param {string} to ISO 8601 date-time with a time zone
 * @returns {number}
 * @throws {Error} when from or to is not such a date-time
 */
export function countReplayDays(from, to) {
    const start = toDate(from, "from");
    const end = toDate(to, "to");
    return start > end ? 0 : dayIndex(end) - dayIndex(start) + 1;
}

function toPosition(row) {
    return { lat: row.lat, lon: row.lon, speed: row.speed, ts: row.ts.toISOString() };
}

/**
 * Position history of the trips in Cassandra, table positions_by_trip (docs/bases/cassandra.md, Q20 and Q22). The live
 * position stays in Redis (position.model.js); this table is the reference kept for the replay.
 * Every trip id must be a uuid, every time an ISO 8601 date-time with a time zone and every point within the bounds of
 * the contract: **each caller must check that before calling** (the validation middleware answers 400). Anything else is a bug, reported by a plain Error before any read or write (logged 500).
 * Cassandra errors propagate unchanged (the service turns them into 503).
 * @param {() => import("cassandra-driver").Client | undefined} getClient Read at call time
 */
export function createPositionHistoryModel(getClient) {
    const execute = (query, params) => getClient().execute(query, params, AT_ONE);

    return {
        /**
         * Q20, Cassandra part: inserts every point, without any read first, all in parallel. A point already stored
         * (same trip and ts) is overwritten with the same values: a batch sent again after a network error is harmless.
         * Not a BATCH: the points of one call may fall on two partitions (around midnight UTC), and a multi-partition
         * BATCH would cost more than separate writes. When one write fails the call rejects: the caller sends the whole
         * batch again.
         * @param {string} tripId
         * @param {{ lat: number, lon: number, speed?: number | null, ts: string }[]} positions `ts`: ISO 8601 date-time with a time zone
         * @returns {Promise<void>}
         */
        async saveMany(tripId, positions) {
            if (!isUuid(tripId)) throw new Error("saveMany expects a uuid");
            if (!Array.isArray(positions)) throw new Error("saveMany expects an array of positions");
            if (positions.length > MAX_POSITIONS_PER_BATCH) {
                throw new Error(`saveMany accepts at most ${MAX_POSITIONS_PER_BATCH} positions`);
            }
            const id = Uuid.fromString(tripId);
            const rows = positions.map((point) => {
                checkPoint(point);
                const time = toDate(point.ts, "ts");
                return [id, utcDay(time), time, point.lat, point.lon, point.speed ?? null];
            });
            await Promise.all(rows.map((params) => execute(INSERT_POSITION, params)));
        },

        /**
         * Q22: the points of a trip between `from` and `to`, both included, oldest first. One query per UTC day covered,
         * each on a single partition, bounded on the clustering key ts and read in its order; every page of a day is read.
         * @param {string} tripId
         * @param {string} from ISO 8601 date-time with a time zone
         * @param {string} to ISO 8601 date-time with a time zone
         * @returns {Promise<{ lat: number, lon: number, speed: number | null, ts: string }[]>} empty when no point lies in
         *   the range, or when `from` is after `to` (the caller answers 400 for the latter before calling)
         * @throws {Error} when the range covers more than MAX_REPLAY_DAYS UTC days (countReplayDays), before reading
         *   Cassandra and before listing the days
         */
        async findRange(tripId, from, to) {
            if (!isUuid(tripId)) throw new Error("findRange expects a uuid");
            const dayCount = countReplayDays(from, to);
            if (dayCount > MAX_REPLAY_DAYS) throw new Error(`findRange covers at most ${MAX_REPLAY_DAYS} UTC days`);
            const start = new Date(from);
            const end = new Date(to);

            const id = Uuid.fromString(tripId);
            const positions = [];
            for (let i = 0; i < dayCount; i += 1) {
                const day = new Date((dayIndex(start) + i) * DAY_MS);
                const result = await execute(SELECT_RANGE, [id, utcDay(day), start, end]);
                for await (const row of result) positions.push(toPosition(row));
            }
            return positions;
        },
    };
}

export const positionHistoryModel = createPositionHistoryModel(() => cassandraClient);
