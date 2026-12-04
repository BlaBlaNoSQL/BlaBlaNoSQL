import { createClient } from "redis";
import { requireEnv } from "./env.js";

/** @type {ReturnType<typeof createClient> | undefined} Set by connectRedis; models read it at query time. */
export let redisClient;

/** Creates the client from the environment and opens the connection. */
export async function connectRedis() {
    let wasReady = false;
    redisClient = createClient({
        url: requireEnv("REDIS_URL"),
        // First connection fails fast instead of retrying forever; once connected, reconnect after an outage
        socket: { reconnectStrategy: (retries, cause) => (wasReady ? Math.min(retries * 200, 5000) : cause) },
    });
    redisClient.on("ready", () => (wasReady = true));
    // Without an "error" listener, node-redis crashes the process on a lost connection
    redisClient.on("error", (err) => console.error(`Redis: ${err.message}`));
    await redisClient.connect();
}

/** One subscriber per client, kept as a promise so that concurrent first calls share a single connection. */
const subscribers = new WeakMap();

/**
 * Returns the connection reserved for Pub/Sub, opened on first use and then reused.
 * A connection in subscribe mode can run no other command, hence a duplicate of the main client.
 * @param {ReturnType<typeof createClient> | undefined} [client] Main client to duplicate (replaced in tests)
 * @returns {Promise<ReturnType<typeof createClient>>}
 */
export function getRedisSubscriber(client = redisClient) {
    if (!client) throw new Error("Redis is not connected: call connectRedis first");
    if (!subscribers.has(client)) subscribers.set(client, openSubscriber(client));
    return subscribers.get(client);
}

/** Opens the duplicate; a failed attempt is forgotten so that the next call tries again. */
async function openSubscriber(client) {
    const subscriber = client.duplicate();
    subscriber.on("error", (err) => console.error(`Redis subscriber: ${err.message}`));
    try {
        await subscriber.connect();
        return subscriber;
    } catch (err) {
        subscribers.delete(client);
        throw err;
    }
}
