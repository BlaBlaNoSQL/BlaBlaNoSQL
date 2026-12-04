import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { healthModel } from "../../models/health.model.js";

describe("healthModel", () => {
    it("sends one light query to each database", async () => {
        const cassandra = { execute: mock.fn(async () => {}) };
        const redis = { isReady: true, ping: mock.fn(async () => "PONG") };
        const mongodb = { command: mock.fn(async () => ({ ok: 1 })) };

        await healthModel.cassandra(cassandra);
        await healthModel.redis(redis);
        await healthModel.mongodb(mongodb);

        assert.equal(cassandra.execute.mock.calls[0].arguments[0], "SELECT release_version FROM system.local");
        assert.equal(redis.ping.mock.callCount(), 1);
        assert.deepEqual(mongodb.command.mock.calls[0].arguments, [{ ping: 1 }]);
    });

    it("rejects when a database was never connected", async () => {
        for (const check of Object.values(healthModel)) await assert.rejects(check(), /not connected/);
    });

    it("does not queue a Redis command while the connection is lost", async () => {
        const redis = { isReady: false, ping: mock.fn() };
        await assert.rejects(healthModel.redis(redis), /not connected/);
        assert.equal(redis.ping.mock.callCount(), 0);
    });
});
