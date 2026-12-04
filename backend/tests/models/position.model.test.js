import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createPositionModel, LIVE_KEY, POSITION_TTL_SECONDS, positionModel } from "../../models/position.model.js";

/** Fake pipeline that records the queued commands. */
function fakeMulti() {
    const calls = [];
    const multi = { calls, execAsPipeline: mock.fn(async () => []) };
    for (const name of ["hSet", "expire", "geoAdd", "publish"]) {
        multi[name] = (...args) => (calls.push([name, ...args]), multi);
    }
    return multi;
}

const position = { lat: 45.8336, lon: 1.2611, speed: 87, ts: "2026-12-18T17:42:05Z", progress: 0.37 };

describe("positionModel", () => {
    describe("save", () => {
        it("writes, expires, maps and publishes the position in one round trip", async () => {
            const multi = fakeMulti();
            const model = createPositionModel(() => ({ multi: () => multi }));

            await model.save("42", position);

            assert.deepEqual(multi.calls, [
                ["hSet", "{trip:42}:pos", { lat: "45.8336", lon: "1.2611", speed: "87", ts: position.ts, progress: "0.37" }],
                ["expire", "{trip:42}:pos", POSITION_TTL_SECONDS],
                ["geoAdd", LIVE_KEY, { longitude: 1.2611, latitude: 45.8336, member: "trip:42" }],
                ["publish", "trip:42", JSON.stringify(position)],
            ]);
            assert.equal(multi.execAsPipeline.mock.callCount(), 1);
            assert.equal(POSITION_TTL_SECONDS, 10 * 60);
        });

        it("propagates a Redis failure", async () => {
            const multi = fakeMulti();
            multi.execAsPipeline = async () => {
                throw new Error("Connection is closed");
            };
            const model = createPositionModel(() => ({ multi: () => multi }));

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

        it("returns null once the position has expired", async () => {
            const model = createPositionModel(() => ({ hGetAll: async () => ({}) }));
            assert.equal(await model.findCurrent("42"), null);
        });
    });

    describe("removeFromLive", () => {
        it("takes the trip off the live map", async () => {
            const client = { zRem: mock.fn(async () => 1) };
            const model = createPositionModel(() => client);

            await model.removeFromLive("42");

            assert.deepEqual(client.zRem.mock.calls[0].arguments, [LIVE_KEY, "trip:42"]);
        });
    });

    it("fails before connectRedis", async () => {
        await assert.rejects(positionModel.findCurrent("42"), TypeError);
    });
});
