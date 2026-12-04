import { connectCassandra } from "./cassandra.js";
import { connectMongodb } from "./mongodb.js";
import { connectRedis } from "./redis.js";

const defaultConnectors = { cassandra: connectCassandra, redis: connectRedis, mongodb: connectMongodb };

/**
 * Connects every database in parallel. A database that is down does not stop the others nor the API:
 * the failure is logged and reported in the result.
 * @param {Record<string, () => Promise<void>>} connectors
 * @returns {Promise<Record<string, boolean>>} Connection state per database
 */
export async function connectDatabases(connectors = defaultConnectors) {
    const names = Object.keys(connectors);
    const results = await Promise.allSettled(names.map((name) => connectors[name]()));
    const state = {};
    results.forEach((result, i) => {
        state[names[i]] = result.status === "fulfilled";
        if (state[names[i]]) console.info(`${names[i]}: connected`);
        else console.error(`${names[i]}: connection failed (${result.reason.message})`);
    });
    return state;
}
