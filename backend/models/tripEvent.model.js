import { redisClient } from "../config/redis.js";
import { isUuid } from "../utils/isUuid.js";

/** Stream of the business events, read by the trip-indexer consumer (docs/bases/redis.md, "Événements"). */
export const EVENTS_KEY = "events:trips";

/** Approximate bound of the stream: Redis trims whole nodes, so it may hold a few more entries. */
export const EVENTS_MAX_LENGTH = 100_000;

const TRIP_FIELDS = [
    "version",
    "origin",
    "destination",
    "departureTime",
    "price",
    "seatsTotal",
    "seatsLeft",
    "status",
    "driver",
];

/**
 * The only types of the contract, with the payload fields each one requires (docs/bases/redis.md). Trip and booking
 * events carry `version`, the version of the trip after the write: the consumer orders the events of a trip by it.
 */
export const REQUIRED_FIELDS = Object.freeze({
    "trip.created": TRIP_FIELDS,
    "trip.updated": TRIP_FIELDS,
    "trip.deleted": ["version"],
    "booking.created": ["tripId", "seatsLeft", "version"],
    "booking.cancelled": ["tripId", "seatsLeft", "version"],
    "review.created": ["targetUserId", "rating", "ratingCount"],
});

export const EVENT_TYPES = Object.freeze(Object.keys(REQUIRED_FIELDS));

/** A full ISO 8601 date-time with a time zone: a number, a bare year or a local time are refused. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

function toDate(occurredAt) {
    if (occurredAt instanceof Date) return occurredAt;
    return typeof occurredAt === "string" && ISO_DATE_TIME.test(occurredAt) ? new Date(occurredAt) : new Date(NaN);
}

/**
 * Checks an event against the contract and returns it as it is sent. Any failure is a bug in the caller.
 * @param {{ type: string, id: string, occurredAt: Date | string, payload: object }} event
 *   `occurredAt` is the instant of the write, for information only: it does not order the events (an API clock does
 *   not follow the order of the lightweight transactions); `payload.version` does
 * @returns {{ type: string, id: string, occurredAt: string, payload: object }} occurredAt in ISO 8601, with milliseconds
 * @throws {Error} for a type outside the contract, an id that is not a uuid, an occurredAt that is not a Date or a full
 *   ISO 8601 date-time with a time zone, a payload that is not an object or lacks a field its type requires, or a
 *   version that is not an integer ≥ 1
 */
export function checkEvent({ type, id, occurredAt, payload } = {}) {
    checkType(type);
    if (!isUuid(id)) throw new Error("Event id must be a uuid");
    const date = toDate(occurredAt);
    if (Number.isNaN(date.getTime())) throw new Error("Event occurredAt must be a Date or a full ISO 8601 date-time");
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Event payload must be an object");
    }
    const missing = REQUIRED_FIELDS[type].filter((field) => payload[field] === undefined);
    if (missing.length > 0) throw new Error(`Event ${type} payload lacks ${missing.join(", ")}`);
    if ("version" in payload && !(Number.isInteger(payload.version) && payload.version >= 1)) {
        throw new Error("Event version must be an integer ≥ 1");
    }
    return { type, id, occurredAt: date.toISOString(), payload };
}

/**
 * Checks that a type belongs to the contract: lets a caller refuse a wrong type before its write.
 * @param {unknown} type
 * @throws {Error} for a type outside the contract
 */
export function checkType(type) {
    if (!Object.hasOwn(REQUIRED_FIELDS, type)) throw new Error(`Unknown event type: ${type}`);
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
         * Refuses at once while Redis is disconnected, instead of letting node-redis queue the command: during an
         * outage the queue would grow with every write, and everything would leave at once on reconnection.
         * @param {{ type: string, id: string, occurredAt: Date | string, payload: object }} event See checkEvent
         * @returns {Promise<string>} Id of the stream entry
         * @throws {Error} what checkEvent throws, before anything is sent, or when Redis is not connected or not ready
         */
        async publish(event) {
            const data = JSON.stringify(checkEvent(event));
            const client = getClient();
            if (!client) throw new Error("Redis is not connected: call connectRedis first");
            if (client.isReady === false) throw new Error("Redis is not ready (disconnected): event not queued");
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
