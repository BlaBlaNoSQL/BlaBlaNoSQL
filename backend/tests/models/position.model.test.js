import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
    createPositionModel,
    LIVE_KEY,
    LIVE_SEEN_KEY,
    POSITION_TTL_SECONDS,
    positionModel,
} from "../../models/position.model.js";

const position = { lat: 45.8336, lon: 1.2611, speed: 87, ts: "2026-12-18T17:42:05Z", progress: 0.37 };
const NOW = Date.parse("2026-12-18T18:00:00Z");

/** Fake client whose eval() answers with the given reply. */
function evalReturning(reply) {
    return { eval: mock.fn(async () => reply) };
}

describe("positionModel", () => {
    describe("save", () => {
        it("sends the position to the conditional script in one round trip", async () => {
            const client = evalReturning(1);
            const model = createPositionModel(() => client);

            assert.equal(await model.save("42", position), true);

            assert.equal(client.eval.mock.callCount(), 1);
            const [script, { keys, arguments: args }] = client.eval.mock.calls[0].arguments;
            assert.match(script, /ZSCORE/);
            assert.deepEqual(keys, ["{trip:42}:pos", LIVE_KEY, LIVE_SEEN_KEY]);
            assert.deepEqual(args, [
                "trip:42",
                String(Date.parse(position.ts)),
                "45.8336",
                "1.2611",
                "87",
                position.ts,
                "0.37",
                String(POSITION_TTL_SECONDS),
                JSON.stringify(position),
            ]);
            assert.equal(POSITION_TTL_SECONDS, 10 * 60);
        });

        it("reports an older position that was ignored", async () => {
            const model = createPositionModel(() => evalReturning(0));
            assert.equal(await model.save("42", position), false);
        });

        it("refuses a position whose time cannot be read, without calling Redis", async () => {
            const client = evalReturning(1);
            const model = createPositionModel(() => client);

            await assert.rejects(model.save("42", { ...position, ts: "yesterday" }), /Invalid position time/);
            assert.equal(client.eval.mock.callCount(), 0);
        });

        it("propagates a Redis failure", async () => {
            const model = createPositionModel(() => ({ eval: async () => Promise.reject(new Error("Connection is closed")) }));
            await assert.rejects(model.save("42", position), /Connection is closed/);
        });
    });

    describe("findCurrent", () => {
        it("turns the stored strings back into numbers", async () => {
            const client = {
                hGetAll: mock.fn(async () => ({
                    lat: "45.8336",
                    lon: "1.2611",
                    speed: "87",
                    ts: position.ts,
                    progress: "0.37",
                })),
            };
            const model = createPositionModel(() => client);

            assert.deepEqual(await model.findCurrent("42"), position);
            assert.deepEqual(client.hGetAll.mock.calls[0].arguments, ["{trip:42}:pos"]);
        });

        it("reads back a position saved without speed as speed null", async () => {
            const hash = { lat: "45.8336", lon: "1.2611", speed: "null", ts: position.ts, progress: "0.37" };
            const model = createPositionModel(() => ({ hGetAll: async () => hash }));
            assert.deepEqual(await model.findCurrent("42"), { ...position, speed: null });
        });

        it("returns null once the position has expired", async () => {
            const model = createPositionModel(() => ({ hGetAll: async () => ({}) }));
            assert.equal(await model.findCurrent("42"), null);
        });
    });

    describe("removeFromLive", () => {
        it("takes the trip off the map and off the last-seen set", async () => {
            const calls = [];
            const multi = {
                zRem: (...args) => (calls.push(args), multi),
                exec: mock.fn(async () => [1, 1]),
            };
            const model = createPositionModel(() => ({ multi: () => multi }));

            await model.removeFromLive("42");

            assert.deepEqual(calls, [
                [LIVE_KEY, "trip:42"],
                [LIVE_SEEN_KEY, "trip:42"],
            ]);
            assert.equal(multi.exec.mock.callCount(), 1);
        });
    });

    describe("purgeStale", () => {
        it("removes the trips silent for longer than the position lifetime", async () => {
            const client = evalReturning(3);
            const model = createPositionModel(
                () => client,
                () => NOW,
            );

            assert.equal(await model.purgeStale(), 3);

            const [script, { keys, arguments: args }] = client.eval.mock.calls[0].arguments;
            assert.match(script, /BYSCORE/);
            assert.deepEqual(keys, [LIVE_KEY, LIVE_SEEN_KEY]);
            assert.deepEqual(args, [String(NOW - POSITION_TTL_SECONDS * 1000)]);
        });

        it("uses the real clock by default", async () => {
            const client = evalReturning(0);
            const before = Date.now();
            await createPositionModel(() => client).purgeStale();
            const limit = Number(client.eval.mock.calls[0].arguments[1].arguments[0]);
            assert.ok(limit >= before - POSITION_TTL_SECONDS * 1000 && limit <= Date.now());
        });
    });

    describe("subscribe", () => {
        /** Fake subscriber connection: records the calls, sends nothing. */
        function fakeSubscriber() {
            return {
                subscribe: mock.fn(async () => {}),
                unsubscribe: mock.fn(async () => {}),
            };
        }

        it("listens to the channel of the trip on the shared subscriber", async () => {
            const subscriber = fakeSubscriber();
            const model = createPositionModel(
                () => undefined,
                () => NOW,
                async () => subscriber,
            );
            const listener = () => {};

            await model.subscribe("42", listener);

            assert.deepEqual(subscriber.subscribe.mock.calls[0].arguments, ["trip:42", listener]);
            assert.equal(subscriber.unsubscribe.mock.callCount(), 0);
        });

        it("returns a function that removes this listener only", async () => {
            const subscriber = fakeSubscriber();
            const model = createPositionModel(
                () => undefined,
                () => NOW,
                async () => subscriber,
            );
            const listener = () => {};

            const stop = await model.subscribe("42", listener);
            await stop();

            assert.deepEqual(subscriber.unsubscribe.mock.calls[0].arguments, ["trip:42", listener]);
        });

        it("fails when the subscriber connection cannot be opened", async () => {
            const model = createPositionModel(
                () => undefined,
                () => NOW,
                async () => {
                    throw new Error("connection refused");
                },
            );
            await assert.rejects(
                model.subscribe("42", () => {}),
                /connection refused/,
            );
        });

        it("uses the Redis subscriber by default, which needs connectRedis", async () => {
            await assert.rejects(
                positionModel.subscribe("42", () => {}),
                /connectRedis/,
            );
        });
    });

    it("fails before connectRedis", async () => {
        await assert.rejects(positionModel.findCurrent("42"), TypeError);
    });
});
