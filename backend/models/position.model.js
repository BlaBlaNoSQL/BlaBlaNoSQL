import { redisClient } from "../config/redis.js";

/** The current position expires 10 minutes after the last point received. */
export const POSITION_TTL_SECONDS = 600;

/** GEO set of the trips on the road, member `trip:<id>`. */
export const LIVE_KEY = "trips:live";

const positionKey = (tripId) => `{trip:${tripId}}:pos`;
const tripMember = (tripId) => `trip:${tripId}`;

/**
 * Live position of a trip in Redis (docs/bases/redis.md). Cassandra `positions_by_trip` stays the reference: this is
 * only the latest point, its progress, the map of trips on the road and the live channel.
 * @param {() => ReturnType<typeof import("redis").createClient> | undefined} getClient Read at call time
 */
export function createPositionModel(getClient) {
    return {
        /**
         * Stores the latest position, refreshes its expiry, moves the trip on the live map and publishes the point,
         * in one round trip. A pipeline rather than MULTI: the keys live on different nodes in Redis Cluster.
         * @param {string} tripId
         * @param {{ lat: number, lon: number, speed: number, ts: string, progress: number }} position
         */
        async save(tripId, position) {
            const { lat, lon, speed, ts, progress } = position;
            const key = positionKey(tripId);
            await getClient()
                .multi()
                .hSet(key, { lat: String(lat), lon: String(lon), speed: String(speed), ts, progress: String(progress) })
                .expire(key, POSITION_TTL_SECONDS)
                .geoAdd(LIVE_KEY, { longitude: lon, latitude: lat, member: tripMember(tripId) })
                .publish(tripMember(tripId), JSON.stringify({ lat, lon, speed, ts, progress }))
                .execAsPipeline();
        },

        /**
         * Reads the latest position (Q21, Q23).
         * @param {string} tripId
         * @returns {Promise<{ lat: number, lon: number, speed: number, ts: string, progress: number } | null>} null once
         *   the key has expired: the caller then reads the last row of positions_by_trip
         */
        async findCurrent(tripId) {
            const hash = await getClient().hGetAll(positionKey(tripId));
            if (!hash || Object.keys(hash).length === 0) return null;
            return {
                lat: Number(hash.lat),
                lon: Number(hash.lon),
                speed: Number(hash.speed),
                ts: hash.ts,
                progress: Number(hash.progress),
            };
        },

        /**
         * Takes the trip off the live map when it ends. The current position stays readable until it expires.
         * @param {string} tripId
         */
        async removeFromLive(tripId) {
            await getClient().zRem(LIVE_KEY, tripMember(tripId));
        },
    };
}

export const positionModel = createPositionModel(() => redisClient);
