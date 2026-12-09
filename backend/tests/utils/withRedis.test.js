import { describe, it, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { withRedis } from "../../utils/withRedis.js";

describe("withRedis", () => {
    beforeEach(() => mock.method(console, "error", () => {}));
    afterEach(() => mock.restoreAll());

    it("returns the result of the operation", async () => {
        assert.equal(await withRedis(async () => 3), 3);
    });

    it("turns a failure into 503", async () => {
        await assert.rejects(
            withRedis(() => Promise.reject(new Error("ECONNREFUSED"))),
            (err) => err.status === 503 && err.code === "SERVICE_UNAVAILABLE",
        );
    });

    it("turns a missing client into 503", async () => {
        const getClient = () => undefined;
        await assert.rejects(
            withRedis(async () => getClient().get("k")),
            (err) => err.status === 503,
        );
    });

    it("answers 503 when Redis does not answer in time (commands queued while disconnected)", async () => {
        await assert.rejects(
            withRedis(() => new Promise(() => {}), 20),
            (err) => err.status === 503,
        );
    });
});
