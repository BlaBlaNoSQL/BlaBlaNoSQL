import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { getRedisSubscriber } from "../../config/redis.js";

/** Fake main client whose duplicate() returns the given subscriber. */
function fakeClient(subscriber) {
    return { duplicate: mock.fn(() => subscriber) };
}

/** Fake subscriber whose connect() runs the given implementation. */
function fakeSubscriber(connect = async () => {}) {
    return { on: mock.fn(), connect: mock.fn(connect) };
}

describe("getRedisSubscriber", () => {
    it("opens a duplicate of the main client and logs its errors", async (t) => {
        const logError = t.mock.method(console, "error", () => {});
        const subscriber = fakeSubscriber();
        const client = fakeClient(subscriber);

        assert.equal(await getRedisSubscriber(client), subscriber);
        assert.equal(subscriber.connect.mock.callCount(), 1);

        const [event, listener] = subscriber.on.mock.calls[0].arguments;
        assert.equal(event, "error");
        listener(new Error("Socket closed unexpectedly"));
        assert.equal(logError.mock.calls[0].arguments[0], "Redis subscriber: Socket closed unexpectedly");
    });

    it("shares one connection between concurrent and later calls", async () => {
        const client = fakeClient(fakeSubscriber());

        const [first, second] = await Promise.all([getRedisSubscriber(client), getRedisSubscriber(client)]);
        const third = await getRedisSubscriber(client);

        assert.equal(first, second);
        assert.equal(first, third);
        assert.equal(client.duplicate.mock.callCount(), 1);
    });

    it("forgets a failed connection so that the next call tries again", async () => {
        let attempts = 0;
        const subscriber = fakeSubscriber(async () => {
            attempts += 1;
            if (attempts === 1) throw new Error("ECONNREFUSED");
        });
        const client = fakeClient(subscriber);

        await assert.rejects(getRedisSubscriber(client), /ECONNREFUSED/);
        assert.equal(await getRedisSubscriber(client), subscriber);
        assert.equal(client.duplicate.mock.callCount(), 2);
    });

    it("refuses to subscribe before connectRedis", () => {
        assert.throws(() => getRedisSubscriber(), /Redis is not connected/);
    });
});
