import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { MongoNetworkTimeoutError, MongoServerError, MongoServerSelectionError } from "mongodb";
import { isMongoOutage, MongoUnavailableError, withMongo } from "../../utils/withMongo.js";

describe("withMongo", () => {
    it("returns the result of the operation", async () => {
        assert.equal(await withMongo(async () => 42), 42);
    });

    it("turns an outage into 503, logged", async (t) => {
        const logError = t.mock.method(console, "error", () => {});
        for (const err of [
            new MongoUnavailableError(),
            new MongoServerSelectionError("no server", {}),
            new MongoNetworkTimeoutError("timed out"),
        ]) {
            await assert.rejects(
                withMongo(async () => Promise.reject(err)),
                { status: 503 },
            );
        }
        assert.equal(logError.mock.callCount(), 3);
    });

    it("lets any other error through unchanged (a broken query stays a 500)", async () => {
        const err = new MongoServerError({ message: "bad $sort", code: 15974 });
        await assert.rejects(
            withMongo(async () => Promise.reject(err)),
            (thrown) => thrown === err,
        );
        assert.equal(isMongoOutage(new Error("other")), false);
    });

    it("runs the operation once", async () => {
        const operation = mock.fn(async () => "ok");
        await withMongo(operation);
        assert.equal(operation.mock.callCount(), 1);
    });
});
