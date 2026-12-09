import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { writeThenPublish } from "../../utils/writeThenPublish.js";

const BOOKING_ID = "b0000000-0000-4000-8000-000000000001";
const TRIP_ID = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const WRITTEN_AT = new Date("2026-12-18T17:30:00.000Z");
const BOOKED = { bookingId: BOOKING_ID, tripId: TRIP_ID, seatsLeft: 2, version: 7, updatedAt: WRITTEN_AT };
const toEvent = (booking) => ({
    type: "booking.created",
    id: booking.bookingId,
    occurredAt: booking.updatedAt,
    payload: { tripId: booking.tripId, seatsLeft: booking.seatsLeft, version: booking.version },
});
const never = () => new Promise(() => {});

describe("writeThenPublish", () => {
    it("writes to Cassandra first, then publishes the event built from the write result", async () => {
        const order = [];
        const write = async () => {
            order.push("write");
            return BOOKED;
        };
        const events = { publish: mock.fn(async () => order.push("publish")) };

        assert.equal(await writeThenPublish("booking.created", write, toEvent, { events }), BOOKED);

        assert.deepEqual(order, ["write", "publish"]);
        assert.deepEqual(events.publish.mock.calls[0].arguments[0], {
            type: "booking.created",
            id: BOOKING_ID,
            occurredAt: "2026-12-18T17:30:00.000Z",
            payload: { tripId: TRIP_ID, seatsLeft: 2, version: 7 },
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

        await writeThenPublish("booking.created", write, toEvent, { events });
        assert.equal(events.publish.mock.callCount(), 1);
    });

    it("publishes nothing and lets the error through when the write fails", async () => {
        const unavailable = new Error("Cassandra unavailable");
        const builder = mock.fn(toEvent);
        const events = { publish: mock.fn(async () => {}) };

        await assert.rejects(
            writeThenPublish("booking.created", () => Promise.reject(unavailable), builder, { events }),
            (err) => err === unavailable,
        );
        assert.equal(builder.mock.callCount(), 0);
        assert.equal(events.publish.mock.callCount(), 0);
    });

    describe("Redis down or slow: the write stays a success", () => {
        it("logs the Redis error with its stack", async (t) => {
            const logError = t.mock.method(console, "error", () => {});
            const refused = new Error("ECONNREFUSED");
            const events = { publish: mock.fn(async () => Promise.reject(refused)) };

            assert.equal(await writeThenPublish("booking.created", async () => BOOKED, toEvent, { events }), BOOKED);
            assert.deepEqual(logError.mock.calls[0].arguments, [`Event booking.created ${BOOKING_ID} not published:`, refused]);
        });

        it("answers after the timeout when Redis never answers (command queued during an outage)", async (t) => {
            const logError = t.mock.method(console, "error", () => {});
            const events = { publish: mock.fn(never) };
            const started = Date.now();

            assert.equal(
                await writeThenPublish("booking.created", async () => BOOKED, toEvent, { events, timeoutMs: 20 }),
                BOOKED,
            );

            assert.ok(Date.now() - started < 1000, "the request waited for Redis");
            assert.match(logError.mock.calls[0].arguments[0], /not published within 20 ms .*left behind/);
        });

        it("waits 500 ms by default, like withRedis", async (t) => {
            t.mock.timers.enable({ apis: ["setTimeout"] });
            t.mock.method(console, "error", () => {});
            const events = { publish: mock.fn(never) };
            let done = false;

            const pending = writeThenPublish("booking.created", async () => BOOKED, toEvent, { events }).then(
                () => (done = true),
            );
            await new Promise((resolve) => setImmediate(resolve));
            t.mock.timers.tick(499);
            await new Promise((resolve) => setImmediate(resolve));
            assert.equal(done, false);
            t.mock.timers.tick(1);
            await pending;
            assert.equal(done, true);
        });

        it("logs a late publication, and a late failure without an unhandled rejection", async (t) => {
            const logError = t.mock.method(console, "error", () => {});
            let succeed;
            let fail;
            const late = { publish: () => new Promise((resolve) => (succeed = resolve)) };
            const lateFailure = { publish: () => new Promise((_, reject) => (fail = reject)) };

            await writeThenPublish("booking.created", async () => BOOKED, toEvent, { events: late, timeoutMs: 5 });
            await writeThenPublish("booking.created", async () => BOOKED, toEvent, { events: lateFailure, timeoutMs: 5 });
            succeed("1-0");
            fail(new Error("socket closed"));
            await new Promise((resolve) => setTimeout(resolve, 5));

            const messages = logError.mock.calls.map((call) => call.arguments[0]);
            assert.ok(messages.some((m) => /published late, after 5 ms/.test(m)));
            assert.ok(messages.some((m) => /not published:$/.test(m)));
        });
    });

    describe("a bug in the caller is thrown, not logged and lost", () => {
        it("lets an error of toEvent through, without publishing", async () => {
            const events = { publish: mock.fn(async () => {}) };
            const broken = () => {
                throw new TypeError("Cannot read properties of undefined (reading 'bookingId')");
            };

            await assert.rejects(
                writeThenPublish("booking.created", async () => BOOKED, broken, { events }),
                TypeError,
            );
            assert.equal(events.publish.mock.callCount(), 0);
        });

        it("refuses an event that breaks the contract, without publishing", async () => {
            const events = { publish: mock.fn(async () => {}) };
            const typo = (booking) => ({ ...toEvent(booking), type: "booking.create" });

            await assert.rejects(
                writeThenPublish("booking.created", async () => BOOKED, typo, { events }),
                /Unknown event type: booking\.create/,
            );
            assert.equal(events.publish.mock.callCount(), 0);
        });

        it("refuses an event without the date of the write", async () => {
            const events = { publish: mock.fn(async () => {}) };
            const undated = (booking) => ({ ...toEvent(booking), occurredAt: undefined });

            await assert.rejects(
                writeThenPublish("booking.created", async () => BOOKED, undated, { events }),
                /occurredAt/,
            );
        });

        it("refuses a wrong type before writing anything", async () => {
            const write = mock.fn(async () => BOOKED);

            await assert.rejects(writeThenPublish("booking.create", write, toEvent), /Unknown event type: booking\.create/);
            assert.equal(write.mock.callCount(), 0);
        });

        it("refuses an event of another type than the write announced, without publishing", async () => {
            const events = { publish: mock.fn(async () => {}) };

            await assert.rejects(
                writeThenPublish("booking.cancelled", async () => BOOKED, toEvent, { events }),
                /Event type booking\.created built for a booking\.cancelled write/,
            );
            assert.equal(events.publish.mock.callCount(), 0);
        });

        it("refuses a booking event without the version of the trip", async () => {
            const events = { publish: mock.fn(async () => {}) };

            await assert.rejects(
                writeThenPublish("booking.created", async () => ({ ...BOOKED, version: undefined }), toEvent, { events }),
                /lacks version/,
            );
        });
    });

    it("publishes through the Redis model by default", async (t) => {
        // No connectRedis in tests: the default model refuses, which shows it was used, and the write stays a success
        const logError = t.mock.method(console, "error", () => {});

        assert.equal(await writeThenPublish("booking.created", async () => BOOKED, toEvent), BOOKED);
        assert.match(logError.mock.calls[0].arguments[1].message, /Redis is not connected/);
    });
});
