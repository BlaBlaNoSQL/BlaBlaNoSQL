import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
    checkEvent,
    checkType,
    createTripEventModel,
    EVENT_TYPES,
    EVENTS_KEY,
    EVENTS_MAX_LENGTH,
    REQUIRED_FIELDS,
    tripEventModel,
} from "../../models/tripEvent.model.js";

const TRIP_ID = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const WRITTEN_AT = new Date("2026-12-18T17:30:00.000Z");
const BOOKED = {
    type: "booking.created",
    id: TRIP_ID,
    occurredAt: WRITTEN_AT,
    payload: { tripId: TRIP_ID, seatsLeft: 2, version: 7 },
};

/** A payload with every field the type requires. */
const fullPayload = (type) => Object.fromEntries(REQUIRED_FIELDS[type].map((field) => [field, 1]));

function setup() {
    const client = { xAdd: mock.fn(async () => "1766079000000-0") };
    return { client, model: createTripEventModel(() => client) };
}

describe("tripEventModel", () => {
    describe("publish", () => {
        it("appends one entry with a single data field, trimmed at about 100 000 entries", async () => {
            const { client, model } = setup();

            assert.equal(await model.publish(BOOKED), "1766079000000-0");

            assert.equal(client.xAdd.mock.callCount(), 1);
            const [key, id, fields, options] = client.xAdd.mock.calls[0].arguments;
            assert.equal(key, "events:trips");
            assert.equal(id, "*");
            assert.deepEqual(Object.keys(fields), ["data"]);
            assert.deepEqual(options, { TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: 100_000 } });
        });

        it("writes the JSON of the contract, dated by the Cassandra write and not by the publication", async () => {
            const { client, model } = setup();

            await model.publish(BOOKED);

            assert.deepEqual(JSON.parse(client.xAdd.mock.calls[0].arguments[2].data), {
                type: "booking.created",
                id: TRIP_ID,
                occurredAt: "2026-12-18T17:30:00.000Z",
                payload: { tripId: TRIP_ID, seatsLeft: 2, version: 7 },
            });
        });

        it("sends nothing for an event that breaks the contract", async () => {
            const { client, model } = setup();

            await assert.rejects(model.publish({ ...BOOKED, type: "booking.create" }), /Unknown event type/);
            assert.equal(client.xAdd.mock.callCount(), 0);
        });

        it("lets a Redis error through", async () => {
            const client = { xAdd: mock.fn(async () => Promise.reject(new Error("ECONNREFUSED"))) };

            await assert.rejects(createTripEventModel(() => client).publish(BOOKED), /ECONNREFUSED/);
        });

        it("refuses at once while Redis is disconnected, instead of letting node-redis queue the command", async () => {
            const client = { isReady: false, xAdd: mock.fn(async () => "1-0") };

            await assert.rejects(createTripEventModel(() => client).publish(BOOKED), /not ready/);
            assert.equal(client.xAdd.mock.callCount(), 0);
        });

        it("says clearly that Redis is not connected before connectRedis", async () => {
            await assert.rejects(tripEventModel.publish(BOOKED), {
                message: "Redis is not connected: call connectRedis first",
            });
        });
    });

    describe("checkEvent", () => {
        it("exposes the six types and the stream settings of docs/bases/redis.md", () => {
            assert.deepEqual(EVENT_TYPES, [
                "trip.created",
                "trip.updated",
                "trip.deleted",
                "booking.created",
                "booking.cancelled",
                "review.created",
            ]);
            assert.equal(EVENTS_KEY, "events:trips");
            assert.equal(EVENTS_MAX_LENGTH, 100_000);
            assert.ok(Object.isFrozen(EVENT_TYPES) && Object.isFrozen(REQUIRED_FIELDS));
        });

        for (const type of EVENT_TYPES) {
            it(`accepts ${type} with the fields it requires`, () => {
                const payload = fullPayload(type);
                assert.deepEqual(checkEvent({ type, id: TRIP_ID, occurredAt: WRITTEN_AT, payload }), {
                    type,
                    id: TRIP_ID,
                    occurredAt: "2026-12-18T17:30:00.000Z",
                    payload,
                });
            });
        }

        it("accepts occurredAt as an ISO string and keeps extra payload fields", () => {
            const event = { ...BOOKED, occurredAt: "2026-12-18T17:30:00Z", payload: { ...BOOKED.payload, extra: true } };
            assert.equal(checkEvent(event).occurredAt, "2026-12-18T17:30:00.000Z");
            assert.equal(checkEvent(event).payload.extra, true);
            assert.equal(
                checkEvent({ ...BOOKED, occurredAt: "2026-12-18T18:30+01:00" }).occurredAt,
                "2026-12-18T17:30:00.000Z",
            );
        });

        it("checkType accepts the six types only", () => {
            for (const type of EVENT_TYPES) assert.doesNotThrow(() => checkType(type));
            assert.throws(() => checkType("booking.create"), /Unknown event type: booking\.create/);
            assert.throws(() => checkType("hasOwnProperty"), /Unknown event type/);
        });

        it("requires the version on every trip and booking event, not on review.created", () => {
            for (const type of EVENT_TYPES) {
                assert.equal(REQUIRED_FIELDS[type].includes("version"), type !== "review.created", type);
            }
        });

        it("accepts a required field set to null or 0, only a missing one is refused", () => {
            assert.doesNotThrow(() => checkEvent({ ...BOOKED, payload: { tripId: TRIP_ID, seatsLeft: 0, version: 1 } }));
            assert.doesNotThrow(() => checkEvent({ ...BOOKED, payload: { tripId: null, seatsLeft: 2, version: 1 } }));
        });

        for (const [label, event, message] of [
            ["an unknown type", { ...BOOKED, type: "trip.archived" }, /Unknown event type: trip\.archived/],
            ["a type inherited from Object", { ...BOOKED, type: "toString" }, /Unknown event type/],
            ["a missing type", { ...BOOKED, type: undefined }, /Unknown event type/],
            ["an id that is not a uuid", { ...BOOKED, id: "42" }, /uuid/],
            ["a missing occurredAt", { ...BOOKED, occurredAt: undefined }, /occurredAt/],
            ["an invalid occurredAt", { ...BOOKED, occurredAt: "yesterday" }, /occurredAt/],
            ["a missing payload", { ...BOOKED, payload: undefined }, /payload must be an object/],
            ["a null payload", { ...BOOKED, payload: null }, /payload must be an object/],
            ["an array payload", { ...BOOKED, payload: [] }, /payload must be an object/],
            ["a booking without tripId", { ...BOOKED, payload: { seatsLeft: 2, version: 1 } }, /lacks tripId$/],
            ["a booking without the trip version", { ...BOOKED, payload: { tripId: TRIP_ID, seatsLeft: 2 } }, /lacks version$/],
            ["a version of 0", { ...BOOKED, payload: { ...BOOKED.payload, version: 0 } }, /version must be an integer/],
            ["a decimal version", { ...BOOKED, payload: { ...BOOKED.payload, version: 1.5 } }, /version must be an integer/],
            ["a version as text", { ...BOOKED, payload: { ...BOOKED.payload, version: "7" } }, /version must be an integer/],
            ["a number as occurredAt", { ...BOOKED, occurredAt: 0 }, /occurredAt/],
            ["a bare year as occurredAt", { ...BOOKED, occurredAt: "2026" }, /occurredAt/],
            ["a date without time", { ...BOOKED, occurredAt: "2026-12-18" }, /occurredAt/],
            ["a local time without zone", { ...BOOKED, occurredAt: "2026-12-18T17:30:00" }, /occurredAt/],
            ["an invalid Date", { ...BOOKED, occurredAt: new Date("nope") }, /occurredAt/],
            [
                "a trip without its fields",
                { ...BOOKED, type: "trip.created", payload: { price: 18 } },
                /lacks version, origin, destination, departureTime, seatsTotal, seatsLeft, status, driver$/,
            ],
            ["no event at all", undefined, /Unknown event type/],
        ]) {
            it(`refuses ${label}`, () => {
                assert.throws(() => checkEvent(event), message);
            });
        }
    });
});
