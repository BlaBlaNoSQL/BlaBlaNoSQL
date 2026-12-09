import { checkEvent, checkType, tripEventModel } from "../models/tripEvent.model.js";
import { REDIS_TIMEOUT_MS } from "./withRedis.js";

/**
 * Runs a Cassandra write, then publishes the event that describes it (docs/bases/redis.md: "Un événement n'est publié
 * qu'après la réussite de l'écriture Cassandra"). Every write on trips, bookings and reviews goes through here.
 *
 * - `type` is checked before the write: a wrong type fails before anything is written.
 * - The write fails: nothing is published, its error goes up unchanged (withCassandra turns an outage into 503).
 * - The event cannot be built or breaks the contract (toEvent throws, other type, missing field, bad version): a bug in
 *   the caller, thrown so that it ends as a logged 500 and the test of the write catches it, instead of every write
 *   silently losing its event. The write is then done: only what depends on its result is checked this late.
 * - Redis is down, fails or does not answer within timeoutMs: the write stays a success, the failure is logged.
 *   Cassandra is the reference and the write is done: an error, or a request hanging, would make the client retry
 *   something already done. A late event is ignored by the consumer if a higher version came first; a lost one is
 *   recovered by the reindex script (issue #19). Deliberate exception to backend/AGENTS.md §3 (log and propagate),
 *   like forgetUser in user.model.js: to be written in §3 with the agreement of the API lead (AGENTS.md §8).
 *
 * @template T
 * @param {string} type Event type, one of EVENT_TYPES
 * @param {() => Promise<T>} write The Cassandra write
 * @param {(result: T) => { type: string, id: string, occurredAt: Date | string, payload: object }} toEvent Builds the
 *   event from the write result: state after the change, with `payload.version` the version of the trip it wrote
 * @param {{ events?: { publish: (event: object) => Promise<unknown> }, timeoutMs?: number }} [options]
 * @returns {Promise<T>} The result of the write
 */
export async function writeThenPublish(type, write, toEvent, { events = tripEventModel, timeoutMs = REDIS_TIMEOUT_MS } = {}) {
    checkType(type);
    const result = await write();
    const event = checkEvent(toEvent(result));
    if (event.type !== type) throw new Error(`Event type ${event.type} built for a ${type} write`);
    const label = `Event ${event.type} ${event.id}`;

    let timedOut = false;
    const sending = Promise.resolve()
        .then(() => events.publish(event))
        .then(
            () => {
                if (timedOut) console.error(`${label} published late, after ${timeoutMs} ms`);
            },
            (err) => {
                console.error(`${label} not published:`, err);
            },
        );
    let timer;
    const deadline = new Promise((resolve) => {
        timer = setTimeout(() => {
            timedOut = true;
            console.error(`${label} not published within ${timeoutMs} ms (Redis down or slow): left behind`);
            resolve();
        }, timeoutMs);
    });
    try {
        await Promise.race([sending, deadline]);
    } finally {
        clearTimeout(timer);
    }
    return result;
}
