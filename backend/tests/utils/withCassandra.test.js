import { describe, it, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { AppError } from "../../utils/AppError.js";
import { isUnknownOutcome, withCassandra } from "../../utils/withCassandra.js";

const { errors, types } = cassandra;

const responseError = (code) => new errors.ResponseError(code, "server error");

describe("withCassandra", () => {
    beforeEach(() => mock.method(console, "error", () => {}));
    afterEach(() => mock.restoreAll());

    it("returns the result of the operation", async () => {
        assert.equal(await withCassandra(async () => "row"), "row");
    });

    for (const [label, err] of [
        ["no host available", new errors.NoHostAvailableError({})],
        ["a client timeout", new errors.OperationTimedOutError("timeout")],
        ["too few replicas", responseError(types.responseErrorCodes.unavailableException)],
        ["a server write timeout", responseError(types.responseErrorCodes.writeTimeout)],
    ]) {
        it(`answers 503 for ${label}`, async () => {
            await assert.rejects(
                withCassandra(() => Promise.reject(err)),
                (thrown) => thrown.status === 503 && thrown.code === "SERVICE_UNAVAILABLE",
            );
        });
    }

    it("lets a broken query through as is, so that it stays a 500", async () => {
        const err = responseError(types.responseErrorCodes.invalid);
        await assert.rejects(
            withCassandra(() => Promise.reject(err)),
            (thrown) => thrown === err,
        );
    });

    it("lets an AppError of the model through (EMAIL_TAKEN)", async () => {
        const err = AppError.conflict("Email already used", "EMAIL_TAKEN");
        await assert.rejects(
            withCassandra(() => Promise.reject(err)),
            (thrown) => thrown === err,
        );
    });
});

describe("isUnknownOutcome", () => {
    const { errors, types } = cassandra;
    const codes = types.responseErrorCodes;

    it("is true for a client timeout or a write timeout: the write may have been applied", () => {
        assert.equal(isUnknownOutcome(new errors.OperationTimedOutError("Client timeout")), true);
        assert.equal(isUnknownOutcome(new errors.ResponseError(codes.writeTimeout, "Write timeout")), true);
    });

    it("is false for a certain failure", () => {
        assert.equal(isUnknownOutcome(new errors.ResponseError(codes.unavailableException, "Unavailable")), false);
        assert.equal(isUnknownOutcome(new errors.ResponseError(codes.readTimeout, "Read timeout")), false);
        assert.equal(isUnknownOutcome(new errors.NoHostAvailableError({})), false);
        assert.equal(isUnknownOutcome(new Error("bug")), false);
        assert.equal(isUnknownOutcome(undefined), false);
    });
});
