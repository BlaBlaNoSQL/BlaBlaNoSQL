import { tripEventModel } from "../models/tripEvent.model.js";

/**
 * Runs a Cassandra write, then publishes the event that describes it (docs/bases/redis.md: "Un événement n'est publié
 * qu'après la réussite de l'écriture Cassandra"). Every write on trips, bookings and reviews goes through here.
 *
 * - The write fails: nothing is published, its error goes up unchanged (withCassandra turns an outage into 503).
 * - The write succeeds but the publication fails: the write stays a success. Cassandra is the reference and the write is
 *   done, so an error would make the client retry something already done. The failure is logged; the MongoDB copy is
 *   rebuilt from Cassandra by the reindex script (issue #19).
 *
 * @template T
 * @param {() => Promise<T>} write The Cassandra write
 * @param {(result: T) => { type: string, id: string, payload: object }} toEvent Builds the event from the write result,
 *   so that the payload carries the state after the change
 * @param {{ publish: (event: { type: string, id: string, payload: object }) => Promise<unknown> }} [events]
 * @returns {Promise<T>} The result of the write
 */
export async function writeThenPublish(write, toEvent, events = tripEventModel) {
    const result = await write();
    let event;
    try {
        event = toEvent(result);
        await events.publish(event);
    } catch (err) {
        // Deliberate exception to backend/AGENTS.md §3 (log and propagate): see above, the write must stay a success
        console.error(`Event ${event?.type ?? "(not built)"} ${event?.id ?? ""} not published: ${err.message}`);
    }
    return result;
}
