import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { connectDatabases } from "../../config/database.js";

describe("connectDatabases", () => {
    it("reports each database, and one failure does not stop the others", async (t) => {
        t.mock.method(console, "info", () => {});
        const logError = t.mock.method(console, "error", () => {});
        const redis = mock.fn(async () => {});

        const state = await connectDatabases({
            cassandra: async () => {
                throw new Error("All host(s) tried for query failed");
            },
            redis,
        });

        assert.deepEqual(state, { cassandra: false, redis: true });
        assert.equal(redis.mock.callCount(), 1);
        assert.match(logError.mock.calls[0].arguments[0], /cassandra: connection failed \(All host/);
    });

    it("returns an empty state when there is nothing to connect", async () => {
        assert.deepEqual(await connectDatabases({}), {});
    });
});
