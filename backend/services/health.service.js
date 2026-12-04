import { healthModel } from "../models/health.model.js";

/** The route is public: the result is kept a few seconds so that repeated calls do not load the databases. */
const CACHE_MS = 5000;
/** Below the 8 s the front waits for an answer. */
const TIMEOUT_MS = 2000;

/**
 * @typedef {object} Health
 * @property {"ok"} status The API itself answers
 * @property {Record<string, "up" | "down">} services State of each database
 */

/**
 * @param {Record<string, () => Promise<void>>} [checks] One check per database, rejecting when it is down
 * @returns {{ getHealth: () => Promise<Health> }}
 */
export function createHealthService(checks = healthModel) {
    let health;
    let expiresAt = 0;

    return {
        getHealth() {
            if (Date.now() >= expiresAt) {
                // The promise itself is kept, so that concurrent calls share a single check
                health = checkAll(checks);
                expiresAt = Date.now() + CACHE_MS;
            }
            return health;
        },
    };
}

export const healthService = createHealthService();

/** Checks every database in parallel; never rejects. */
async function checkAll(checks) {
    const names = Object.keys(checks);
    const states = await Promise.all(names.map((name) => checkOne(name, checks[name])));
    return { status: "ok", services: Object.fromEntries(names.map((name, i) => [name, states[i]])) };
}

/** The reason of a failure goes to the server logs only, never to the client. */
async function checkOne(name, check) {
    let timer;
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer after ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
    });
    try {
        await Promise.race([check(), timeout]);
        return "up";
    } catch (err) {
        console.error(`health: ${name} is down (${err.message})`);
        return "down";
    } finally {
        clearTimeout(timer);
    }
}
