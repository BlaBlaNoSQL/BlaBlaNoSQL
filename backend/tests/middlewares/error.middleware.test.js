import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { errorHandler } from "../../middlewares/error.middleware.js";
import { AppError } from "../../utils/AppError.js";

/** Minimal stand-in for an Express response that records what was sent. */
function fakeResponse({ headersSent = false } = {}) {
    return {
        headersSent,
        statusCode: undefined,
        body: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

describe("errorHandler", () => {
    it("formats an AppError with its own status and code", () => {
        const res = fakeResponse();
        errorHandler(new AppError(404, "TRIP_NOT_FOUND", "Trip not found"), {}, res, () => {});
        assert.equal(res.statusCode, 404);
        assert.deepEqual(res.body, { error: { code: "TRIP_NOT_FOUND", message: "Trip not found" } });
    });

    it("derives the code from the status of an exposed 4xx error", () => {
        const res = fakeResponse();
        const err = Object.assign(new Error("request entity too large"), { status: 413, expose: true });
        errorHandler(err, {}, res, () => {});
        assert.equal(res.statusCode, 413);
        assert.equal(res.body.error.code, "PAYLOAD_TOO_LARGE");
    });

    it("hides the details of an unexpected error behind a 500", (t) => {
        t.mock.method(console, "error", () => {});
        const res = fakeResponse();
        errorHandler(new Error("db password leaked"), {}, res, () => {});
        assert.equal(res.statusCode, 500);
        assert.deepEqual(res.body, { error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
    });

    it("answers 500 when a non-object value is thrown", (t) => {
        t.mock.method(console, "error", () => {});
        for (const value of [null, undefined, "boom"]) {
            const res = fakeResponse();
            errorHandler(value, {}, res, () => {});
            assert.equal(res.statusCode, 500);
            assert.equal(res.body.error.code, "INTERNAL_ERROR");
        }
    });

    it("delegates to Express when the response has already started", () => {
        const res = fakeResponse({ headersSent: true });
        const next = mock.fn();
        const err = new Error("late failure");
        errorHandler(err, {}, res, next);
        assert.equal(next.mock.callCount(), 1);
        assert.equal(next.mock.calls[0].arguments[0], err);
        assert.equal(res.statusCode, undefined);
    });
});
