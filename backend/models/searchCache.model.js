import { createHash } from "node:crypto";
import { redisClient } from "../config/redis.js";

/** Life of a cached search result (docs/bases/redis.md, `search:<hash>`). */
export const SEARCH_CACHE_TTL_S = 60;

/**
 * Key of a search: `search:` and the SHA-256 of the criteria, keys sorted and empty values left out, so that two
 * identical searches share one entry whatever the order of their parameters.
 * @param {Record<string, unknown>} criteria Plain values only (text, number, boolean)
 */
export function searchCacheKey(criteria) {
    const entries = Object.entries(criteria)
        .filter(([, value]) => value !== undefined && value !== null && value !== "")
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `search:${createHash("sha256").update(JSON.stringify(entries)).digest("hex")}`;
}

/**
 * Results of a search kept 60 s in Redis.
 * @param {() => import("redis").RedisClientType | undefined} getClient Read at call time
 */
export function createSearchCacheModel(getClient) {
    function client() {
        const redis = getClient();
        if (!redis) throw new Error("Redis is not connected: call connectRedis first");
        return redis;
    }

    return {
        /** @returns {Promise<unknown | null>} the stored value, null when absent or expired */
        async get(key) {
            const text = await client().get(key);
            return text === null ? null : JSON.parse(text);
        },

        /** Replaces the value of the key, kept SEARCH_CACHE_TTL_S seconds. */
        async set(key, value) {
            await client().set(key, JSON.stringify(value), { EX: SEARCH_CACHE_TTL_S });
        },
    };
}

export const searchCacheModel = createSearchCacheModel(() => redisClient);
