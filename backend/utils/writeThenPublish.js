import { checkEvent, tripEventModel } from "../models/tripEvent.model.js";
import { REDIS_TIMEOUT_MS } from "./withRedis.js";

/**
 * Runs a Cassandra write, then publishes the event that describes it (docs/bases/redis.md: "Un événement n'est publié
 * qu'après la réussite de l'écriture Cassandra"). Every write on trips, bookings and reviews goes through here.
 *
 * - The write fails: nothing is published, its error goes up unchanged (withCassandra turns an outage into 503).
 * - The event cannot be built or breaks the contract (toEvent throws, unknown type, missing field): a bug in the caller,
 *   thrown so that it ends as a logged 500 and a test catches it, instead of every write silently losing its event.
 * - Redis fails or does not answer within timeoutMs: the write stays a success, the failure is logged. Cassandra is the
 *   reference and the write is done: an error, or a request hanging while node-redis queues the command during an
 *   outage, would make the client retry something already done. A queued XADD may still leave after a reconnection:
 *   the event is then late, and its occurredAt lets the consumer ignore it if a newer one came first. A lost event is
 *   recovered by the reindex script (issue #19). Deliberate exception to backend/AGENTS.md §3 (docs/decisions.md).
 *
 * @template T
 * @param {() => Promise<T>} write The Cassandra write
 * @param {(result: T) => { type: string, id: string, occurredAt: Date | string, payload: object }} toEvent Builds the
 *   event from the write result: state after the change, and occurredAt = the instant of the write
 * @param {{ events?: { publish: (event: object) => Promise<unknown> }, timeoutMs?: number }} [options]
 * @returns {Promise<T>} The result of the write
 */
export async function writeThenPublish(write, toEvent, { events = tripEventModel, timeoutMs = REDIS_TIMEOUT_MS } = {}) {
    const result = await write();
    const event = checkEvent(toEvent(result));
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
