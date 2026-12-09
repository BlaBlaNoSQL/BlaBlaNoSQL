import { redisClient } from "../config/redis.js";
import { isUuid } from "../utils/isUuid.js";

/** Stream of the business events, read by the trip-indexer consumer (docs/bases/redis.md, "Événements"). */
export const EVENTS_KEY = "events:trips";

/** Approximate bound of the stream: Redis trims whole nodes, so it may hold a few more entries. */
export const EVENTS_MAX_LENGTH = 100_000;

/** The only types of the contract, with the payload fields each one requires (docs/bases/redis.md). */
export const REQUIRED_FIELDS = Object.freeze({
    "trip.created": ["departureTime", "price", "seatsTotal", "seatsLeft", "status"],
    "trip.updated": ["departureTime", "price", "seatsTotal", "seatsLeft", "status"],
    "trip.deleted": [],
    "booking.created": ["tripId", "seatsLeft"],
    "booking.cancelled": ["tripId", "seatsLeft"],
    "review.created": ["targetUserId", "rating", "ratingCount"],
});

export const EVENT_TYPES = Object.freeze(Object.keys(REQUIRED_FIELDS));

/**
 * Checks an event against the contract and returns it as it is sent. Any failure is a bug in the caller.
 * @param {{ type: string, id: string, occurredAt: Date | string, payload: object }} event
 *   `occurredAt` is the instant of the Cassandra write (the updatedAt it wrote), not of the publication: the consumer
 *   uses it to ignore an event older than its copy, since two publications can reach the stream out of order
 * @returns {{ type: string, id: string, occurredAt: string, payload: object }} occurredAt in ISO 8601, with milliseconds
 * @throws {Error} for a type outside the contract, an id that is not a uuid, a missing or invalid occurredAt, or a payload
 *   that is not an object or lacks a field its type requires
 */
export function checkEvent({ type, id, occurredAt, payload } = {}) {
    if (!Object.hasOwn(REQUIRED_FIELDS, type)) throw new Error(`Unknown event type: ${type}`);
    if (!isUuid(id)) throw new Error("Event id must be a uuid");
    const date = occurredAt instanceof Date ? occurredAt : new Date(occurredAt ?? NaN);
    if (Number.isNaN(date.getTime())) throw new Error("Event occurredAt must be the date of the Cassandra write");
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Event payload must be an object");
    }
    const missing = REQUIRED_FIELDS[type].filter((field) => payload[field] === undefined);
    if (missing.length > 0) throw new Error(`Event ${type} payload lacks ${missing.join(", ")}`);
    return { type, id, occurredAt: date.toISOString(), payload };
}

/**
 * Publication of the events that follow a Cassandra write (docs/bases/redis.md, "Événements : le Stream events:trips").
 * Only call it once the write has succeeded: use utils/writeThenPublish.js rather than this model directly.
 * @param {() => ReturnType<typeof import("redis").createClient> | undefined} getClient Read at call time
 */
export function createTripEventModel(getClient) {
    return {
        /**
         * Appends one event to the stream: a single field `data`, holding the checked event as JSON.
         * @param {{ type: string, id: string, occurredAt: Date | string, payload: object }} event See checkEvent
         * @returns {Promise<string>} Id of the stream entry
         * @throws {Error} what checkEvent throws, before anything is sent, or when Redis is not connected
         */
        async publish(event) {
            const data = JSON.stringify(checkEvent(event));
            const client = getClient();
            if (!client) throw new Error("Redis is not connected: call connectRedis first");
            return client.xAdd(
                EVENTS_KEY,
                "*",
                { data },
                { TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: EVENTS_MAX_LENGTH } },
            );
        },
    };
}

export const tripEventModel = createTripEventModel(() => redisClient);
