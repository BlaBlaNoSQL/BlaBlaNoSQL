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
