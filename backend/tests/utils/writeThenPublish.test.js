import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { writeThenPublish } from "../../utils/writeThenPublish.js";

const BOOKING_ID = "b0000000-0000-4000-8000-000000000001";
const TRIP_ID = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const BOOKED = { bookingId: BOOKING_ID, tripId: TRIP_ID, seatsLeft: 2 };
const toEvent = (booking) => ({
    type: "booking.created",
    id: booking.bookingId,
    payload: { tripId: booking.tripId, seatsLeft: booking.seatsLeft },
});

describe("writeThenPublish", () => {
    it("writes to Cassandra first, then publishes the event built from the write result", async () => {
        const order = [];
        const write = mock.fn(async () => {
            order.push("write");
            return BOOKED;
        });
        const events = { publish: mock.fn(async () => order.push("publish")) };

        const result = await writeThenPublish(write, toEvent, events);

        assert.equal(result, BOOKED);
        assert.deepEqual(order, ["write", "publish"]);
        assert.deepEqual(events.publish.mock.calls[0].arguments[0], {
            type: "booking.created",
            id: BOOKING_ID,
            payload: { tripId: TRIP_ID, seatsLeft: 2 },
        });
    });

    it("waits for the write to finish before publishing", async () => {
        let writeDone = false;
        const write = async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            writeDone = true;
            return BOOKED;
        };
        const events = { publish: mock.fn(async () => assert.ok(writeDone, "published before the end of the write")) };

        await writeThenPublish(write, toEvent, events);
        assert.equal(events.publish.mock.callCount(), 1);
    });

    it("publishes nothing and lets the error through when the write fails", async () => {
        const unavailable = new Error("Cassandra unavailable");
        const builder = mock.fn(toEvent);
        const events = { publish: mock.fn(async () => {}) };

        await assert.rejects(
            writeThenPublish(() => Promise.reject(unavailable), builder, events),
            (err) => err === unavailable,
        );
        assert.equal(builder.mock.callCount(), 0);
        assert.equal(events.publish.mock.callCount(), 0);
    });

    it("keeps the write a success and logs when the publication fails", async (t) => {
        const logError = t.mock.method(console, "error", () => {});
        const events = { publish: mock.fn(async () => Promise.reject(new Error("ECONNREFUSED"))) };

        assert.equal(await writeThenPublish(async () => BOOKED, toEvent, events), BOOKED);
        assert.match(
            logError.mock.calls[0].arguments[0],
            new RegExp(`booking\\.created ${BOOKING_ID} not published: ECONNREFUSED`),
        );
    });

    it("keeps the write a success and logs when the event cannot be built", async (t) => {
        const logError = t.mock.method(console, "error", () => {});
        const events = { publish: mock.fn(async () => {}) };
        const broken = () => {
            throw new Error("no bookingId");
        };

        assert.equal(await writeThenPublish(async () => BOOKED, broken, events), BOOKED);
        assert.equal(events.publish.mock.callCount(), 0);
        assert.match(logError.mock.calls[0].arguments[0], /\(not built\) {2}not published: no bookingId/);
    });

    it("publishes through the Redis model by default", async (t) => {
        // No connectRedis in tests: the default model fails, which shows it was used, and the write stays a success
        const logError = t.mock.method(console, "error", () => {});

        assert.equal(await writeThenPublish(async () => BOOKED, toEvent), BOOKED);
        assert.match(logError.mock.calls[0].arguments[0], /booking\.created .* not published/);
    });
});
