import { getRedisSubscriber, redisClient } from "../config/redis.js";

/** The current position expires 10 minutes after the last point received. */
export const POSITION_TTL_SECONDS = 600;

/** GEO set of the trips on the road, member `trip:<id>`. */
export const LIVE_KEY = "trips:live";

/**
 * Same members as LIVE_KEY, scored by the time of their last position (ms). A GEO set has no expiry per member and
 * its score is the geohash: this companion set is what lets a trip that stopped sending positions leave the map.
 */
export const LIVE_SEEN_KEY = "trips:live:seen";

const positionKey = (tripId) => `{trip:${tripId}}:pos`;
const tripMember = (tripId) => `trip:${tripId}`;

/**
 * Writes a position only if it is newer than the last one stored for the trip: two batches processed in parallel, or
 * one replayed after a network retry, must not bring an older point back. One round trip, applied as a whole.
 * Single Redis node only: in Redis Cluster the keys live in different slots and a script cannot touch them together.
 * Returns 1 when written, 0 when the position was not newer.
 */
const SAVE_SCRIPT = `
local last = redis.call('ZSCORE', KEYS[3], ARGV[1])
if last and tonumber(last) >= tonumber(ARGV[2]) then return 0 end
redis.call('HSET', KEYS[1], 'lat', ARGV[3], 'lon', ARGV[4], 'speed', ARGV[5], 'ts', ARGV[6], 'progress', ARGV[7])
redis.call('EXPIRE', KEYS[1], ARGV[8])
redis.call('GEOADD', KEYS[2], ARGV[4], ARGV[3], ARGV[1])
redis.call('ZADD', KEYS[3], ARGV[2], ARGV[1])
redis.call('PUBLISH', ARGV[1], ARGV[9])
return 1
`;

/** Removes from the map the trips whose last position is older than ARGV[1] (ms); returns how many. */
const PURGE_SCRIPT = `
local stale = redis.call('ZRANGE', KEYS[2], '-inf', ARGV[1], 'BYSCORE', 'LIMIT', 0, 1000)
if #stale > 0 then
    redis.call('ZREM', KEYS[1], unpack(stale))
    redis.call('ZREM', KEYS[2], unpack(stale))
end
return #stale
`;

/**
 * Live position of a trip in Redis (docs/bases/redis.md). Cassandra `positions_by_trip` stays the reference: this is
 * only the latest point, its progress, the map of trips on the road and the live channel.
 * @param {() => ReturnType<typeof import("redis").createClient> | undefined} getClient Read at call time
 * @param {() => number} [now] Current time in ms (replaced in tests)
 * @param {() => Promise<ReturnType<typeof import("redis").createClient>>} [getSubscriber] Pub/Sub connection
 */
export function createPositionModel(getClient, now = () => Date.now(), getSubscriber = () => getRedisSubscriber()) {
    return {
        /**
         * Stores the latest position, refreshes its expiry, moves the trip on the live map and publishes the point,
         * in one round trip, unless a newer position of the trip is already stored.
         * @param {string} tripId
         * @param {{ lat: number, lon: number, speed: number | null, ts: string, progress: number }} position `ts` in ISO 8601
         * @returns {Promise<boolean>} false when the position was older than the stored one and was ignored
         */
        async save(tripId, position) {
            const { lat, lon, speed, ts, progress } = position;
            const time = Date.parse(ts);
            if (Number.isNaN(time)) throw new Error(`Invalid position time: ${ts}`);
            const written = await getClient().eval(SAVE_SCRIPT, {
                keys: [positionKey(tripId), LIVE_KEY, LIVE_SEEN_KEY],
                arguments: [
                    tripMember(tripId),
                    String(time),
                    String(lat),
                    String(lon),
                    String(speed),
                    ts,
                    String(progress),
                    String(POSITION_TTL_SECONDS),
                    JSON.stringify({ lat, lon, speed, ts, progress }),
                ],
            });
            return written === 1;
        },

        /**
         * Listens to the live channel of a trip, fed by save() (Q24). Every follower adds its own listener on the
         * shared subscriber connection: Redis receives one SUBSCRIBE per trip, however many people follow it.
         * @param {string} tripId
         * @param {(message: string) => void} listener Gets the message as published: the position in JSON
         * @returns {Promise<() => Promise<void>>} Removes this listener only; the other followers keep theirs
         */
        async subscribe(tripId, listener) {
            const subscriber = await getSubscriber();
            const channel = tripMember(tripId);
            await subscriber.subscribe(channel, listener);
            return () => subscriber.unsubscribe(channel, listener);
        },

        /**
         * Reads the latest position (Q21, Q23).
         * @param {string} tripId
         * @returns {Promise<{ lat: number, lon: number, speed: number | null, ts: string, progress: number } | null>} null once
         *   the key has expired: the caller then reads the last row of positions_by_trip
         */
        async findCurrent(tripId) {
            const hash = await getClient().hGetAll(positionKey(tripId));
            if (!hash || Object.keys(hash).length === 0) return null;
            return {
                lat: Number(hash.lat),
                lon: Number(hash.lon),
                // save() writes String(null) when no speed was given
                speed: hash.speed === "null" ? null : Number(hash.speed),
                ts: hash.ts,
                progress: Number(hash.progress),
            };
        },

        /**
         * Takes the trip off the live map when it ends. The current position stays readable until it expires.
         * @param {string} tripId
         */
        async removeFromLive(tripId) {
            await getClient().multi().zRem(LIVE_KEY, tripMember(tripId)).zRem(LIVE_SEEN_KEY, tripMember(tripId)).exec();
        },

        /**
         * Takes off the map the trips that sent no position for POSITION_TTL_SECONDS (crashed simulator, driver out of
         * network): their current position has expired too. Run by the API every minute; at most 1000 per call.
         * @returns {Promise<number>} Number of trips removed
         */
        async purgeStale() {
            return getClient().eval(PURGE_SCRIPT, {
                keys: [LIVE_KEY, LIVE_SEEN_KEY],
                arguments: [String(now() - POSITION_TTL_SECONDS * 1000)],
            });
        },
    };
}

export const positionModel = createPositionModel(() => redisClient);
