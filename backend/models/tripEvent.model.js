import { redisClient } from "../config/redis.js";
import { isUuid } from "../utils/isUuid.js";

/** Stream of the business events, read by the trip-indexer consumer (docs/bases/redis.md, "Événements"). */
export const EVENTS_KEY = "events:trips";

/** Approximate bound of the stream: Redis trims whole nodes, so it may hold a few more entries. */
export const EVENTS_MAX_LENGTH = 100_000;

/** The only types of the contract; each one names what its id is. */
export const EVENT_TYPES = Object.freeze([
    "trip.created",
    "trip.updated",
    "trip.deleted",
    "booking.created",
    "booking.cancelled",
    "review.created",
]);

/**
 * Publication of the events that follow a Cassandra write (docs/bases/redis.md, "Événements : le Stream events:trips").
 * Only call it once the write has succeeded: use utils/writeThenPublish.js rather than this model directly.
 * @param {() => ReturnType<typeof import("redis").createClient> | undefined} getClient Read at call time
 * @param {() => Date} [now] Current time (replaced in tests)
 */
export function createTripEventModel(getClient, now = () => new Date()) {
    return {
        /**
         * Appends one event to the stream: a single field `data`, holding `{ type, id, occurredAt, payload }` as JSON.
         * @param {{ type: string, id: string, payload: object }} event `id` is the trip, booking or review id;
         *   `payload` is the state after the change, in camelCase (docs/bases/redis.md lists its fields per type)
         * @returns {Promise<string>} Id of the stream entry
         * @throws {Error} for a type outside the contract, an id that is not a uuid or a payload that is not an object:
         *   bugs in the caller, checked before anything is sent
         */
        async publish({ type, id, payload }) {
            if (!EVENT_TYPES.includes(type)) throw new Error(`Unknown event type: ${type}`);
            if (!isUuid(id)) throw new Error("Event id must be a uuid");
            if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
                throw new Error("Event payload must be an object");
            }
            const data = JSON.stringify({ type, id, occurredAt: now().toISOString(), payload });
            return getClient().xAdd(
                EVENTS_KEY,
                "*",
                { data },
                { TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: EVENTS_MAX_LENGTH } },
            );
        },
    };
}

export const tripEventModel = createTripEventModel(() => redisClient);
