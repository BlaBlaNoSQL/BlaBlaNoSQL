import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { isUuid } from "../utils/isUuid.js";

const { consistencies, LocalDate, Uuid } = cassandra.types;

/** Positions are written and read at ONE (docs/architecture/architecture.md): a lost point is replaced by the next one. */
const AT_ONE = { prepare: true, consistency: consistencies.one };

/** Most points accepted in one call to saveMany: bounds the writes in flight for one request. */
export const MAX_POSITIONS_PER_BATCH = 100;

/** Most UTC days one replay may cover (one query per day): the caller must refuse a longer range before calling. */
export const MAX_REPLAY_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

const INSERT_POSITION = "INSERT INTO positions_by_trip (trip_id, day, ts, lat, lon, speed) VALUES (?, ?, ?, ?, ?, ?)";
const SELECT_RANGE =
    "SELECT ts, lat, lon, speed FROM positions_by_trip WHERE trip_id = ? AND day = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC";

/** Partition day of a point: its UTC date, never the local one, so that every API instance picks the same partition. */
const utcDay = (date) => LocalDate.fromString(date.toISOString().slice(0, 10));

/** Parses an ISO 8601 time; a malformed one is a bug of the caller (validated upstream), hence a plain Error. */
function toDate(value, name) {
    if (typeof value !== "string" && !(value instanceof Date)) throw new Error(`${name} must be an ISO 8601 string`);
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error(`${name} is not a valid time`);
    return date;
}

/** First instant of each UTC day covered by [from, to], oldest first. */
function daysCovered(from, to) {
    const days = [];
    for (let day = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()); day <= to.getTime(); day += DAY_MS) {
        days.push(new Date(day));
    }
    return days;
}

function toPosition(row) {
    return { lat: row.lat, lon: row.lon, speed: row.speed, ts: row.ts.toISOString() };
}

/**
 * Position history of the trips in Cassandra, table positions_by_trip (docs/bases/cassandra.md, Q20 and Q22). The live
 * position stays in Redis (position.model.js); this table is the reference kept for the replay.
 * Every trip id must be a uuid and every time valid: **each caller must check that before calling** (the validation
 * middleware answers 400). Anything else is a bug, reported by a plain Error before any read or write (logged 500).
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
         * @param {{ lat: number, lon: number, speed?: number | null, ts: string }[]} positions `ts` in ISO 8601 UTC
         * @returns {Promise<void>}
         */
        async saveMany(tripId, positions) {
            if (!isUuid(tripId)) throw new Error("saveMany expects a uuid");
            if (!Array.isArray(positions)) throw new Error("saveMany expects an array of positions");
            if (positions.length > MAX_POSITIONS_PER_BATCH) {
                throw new Error(`saveMany accepts at most ${MAX_POSITIONS_PER_BATCH} positions`);
            }
            const id = Uuid.fromString(tripId);
            const rows = positions.map(({ lat, lon, speed, ts }) => {
                const time = toDate(ts, "ts");
                return [id, utcDay(time), time, lat, lon, speed ?? null];
            });
            await Promise.all(rows.map((params) => execute(INSERT_POSITION, params)));
        },

        /**
         * Q22: the points of a trip between `from` and `to`, both included, oldest first. One query per UTC day covered,
         * each on a single partition and bounded on the clustering key ts; every page of a day is read.
         * @param {string} tripId
         * @param {string} from ISO 8601
         * @param {string} to ISO 8601
         * @returns {Promise<{ lat: number, lon: number, speed: number | null, ts: string }[]>} empty when no point lies in
         *   the range, or when `from` is after `to` (the caller answers 400 for the latter before calling)
         * @throws {Error} when the range covers more than MAX_REPLAY_DAYS UTC days, without reading Cassandra
         */
        async findRange(tripId, from, to) {
            if (!isUuid(tripId)) throw new Error("findRange expects a uuid");
            const start = toDate(from, "from");
            const end = toDate(to, "to");
            if (start > end) return [];
            const days = daysCovered(start, end);
            if (days.length > MAX_REPLAY_DAYS) throw new Error(`findRange covers at most ${MAX_REPLAY_DAYS} days`);

            const id = Uuid.fromString(tripId);
            const positions = [];
            for (const day of days) {
                const result = await execute(SELECT_RANGE, [id, utcDay(day), start, end]);
                for await (const row of result) positions.push(toPosition(row));
            }
            return positions;
        },
    };
}

export const positionHistoryModel = createPositionHistoryModel(() => cassandraClient);
