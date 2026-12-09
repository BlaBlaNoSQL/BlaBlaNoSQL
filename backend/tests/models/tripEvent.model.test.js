import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
    createTripEventModel,
    EVENT_TYPES,
    EVENTS_KEY,
    EVENTS_MAX_LENGTH,
    tripEventModel,
} from "../../models/tripEvent.model.js";

const TRIP_ID = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const NOW = new Date("2026-12-18T17:30:00.000Z");

function setup() {
    const client = { xAdd: mock.fn(async () => "1766079000000-0") };
    return {
        client,
        model: createTripEventModel(
            () => client,
            () => NOW,
        ),
    };
}

describe("tripEventModel", () => {
    it("appends one entry with a single data field, trimmed at about 100 000 entries", async () => {
        const { client, model } = setup();

        const entryId = await model.publish({
            type: "booking.created",
            id: TRIP_ID,
            payload: { tripId: TRIP_ID, seatsLeft: 2 },
        });

        assert.equal(entryId, "1766079000000-0");
        assert.equal(client.xAdd.mock.callCount(), 1);
        const [key, id, fields, options] = client.xAdd.mock.calls[0].arguments;
        assert.equal(key, "events:trips");
        assert.equal(id, "*");
        assert.deepEqual(Object.keys(fields), ["data"]);
        assert.deepEqual(options, { TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: 100_000 } });
    });

    it("writes the JSON of the contract: type, id, occurredAt in ISO 8601, payload", async () => {
        const { client, model } = setup();

        await model.publish({ type: "trip.deleted", id: TRIP_ID, payload: {} });

        assert.deepEqual(JSON.parse(client.xAdd.mock.calls[0].arguments[2].data), {
            type: "trip.deleted",
            id: TRIP_ID,
            occurredAt: "2026-12-18T17:30:00.000Z",
            payload: {},
        });
    });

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
        assert.ok(Object.isFrozen(EVENT_TYPES));
    });

    for (const type of EVENT_TYPES) {
        it(`accepts the type ${type}`, async () => {
            const { client, model } = setup();
            await model.publish({ type, id: TRIP_ID, payload: {} });
            assert.equal(client.xAdd.mock.callCount(), 1);
        });
    }

    for (const [label, event, message] of [
        ["an unknown type", { type: "trip.archived", id: TRIP_ID, payload: {} }, /Unknown event type: trip\.archived/],
        ["a missing type", { id: TRIP_ID, payload: {} }, /Unknown event type/],
        ["an id that is not a uuid", { type: "trip.created", id: "42", payload: {} }, /uuid/],
        ["a missing payload", { type: "trip.created", id: TRIP_ID }, /payload/],
        ["a null payload", { type: "trip.created", id: TRIP_ID, payload: null }, /payload/],
        ["an array payload", { type: "trip.created", id: TRIP_ID, payload: [] }, /payload/],
    ]) {
        it(`refuses ${label} without sending anything`, async () => {
            const { client, model } = setup();
            await assert.rejects(model.publish(event), message);
            assert.equal(client.xAdd.mock.callCount(), 0);
        });
    }

    it("lets a Redis error through", async () => {
        const client = { xAdd: mock.fn(async () => Promise.reject(new Error("ECONNREFUSED"))) };
        const model = createTripEventModel(
            () => client,
            () => NOW,
        );

        await assert.rejects(model.publish({ type: "trip.deleted", id: TRIP_ID, payload: {} }), /ECONNREFUSED/);
    });

    it("dates the event with the real clock by default", async () => {
        const client = { xAdd: mock.fn(async () => "1-0") };
        const before = Date.now();

        await createTripEventModel(() => client).publish({ type: "trip.deleted", id: TRIP_ID, payload: {} });

        const occurredAt = Date.parse(JSON.parse(client.xAdd.mock.calls[0].arguments[2].data).occurredAt);
        assert.ok(occurredAt >= before && occurredAt <= Date.now());
    });

    it("fails before connectRedis instead of dropping the event", async () => {
        await assert.rejects(tripEventModel.publish({ type: "trip.deleted", id: TRIP_ID, payload: {} }), TypeError);
    });
});
