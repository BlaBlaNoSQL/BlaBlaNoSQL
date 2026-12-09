import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validatePagination } from "../../middlewares/validate.js";
import { AppError } from "../../utils/AppError.js";

const run = (middleware, query) => {
    const req = { query };
    let nextCalled = false;
    middleware(req, {}, () => {
        nextCalled = true;
    });
    return { req, nextCalled };
};

const isValidationOn = (field) => (err) =>
    err instanceof AppError && err.status === 400 && err.details.some((detail) => detail.field === field);

describe("validatePagination", () => {
    it("uses the default limit of 20 and no cursor", () => {
        const { req, nextCalled } = run(validatePagination(), {});
        assert.equal(nextCalled, true);
        assert.deepEqual(req.pagination, { limit: 20, cursor: undefined });
    });

    it("accepts the bounds and a hexadecimal cursor", () => {
        const { req } = run(validatePagination(), { limit: "50", cursor: "0A1b2c" });
        assert.deepEqual(req.pagination, { limit: 50, cursor: "0A1b2c" });
    });

    it("takes its default limit, maximum and cursor length from its options", () => {
        const middleware = validatePagination({ defaultLimit: 5, maxLimit: 10, maxCursorLength: 4 });
        assert.deepEqual(run(middleware, {}).req.pagination, { limit: 5, cursor: undefined });
        assert.throws(() => run(middleware, { limit: "11" }), isValidationOn("limit"));
        assert.throws(() => run(middleware, { cursor: "abcde" }), isValidationOn("cursor"));
    });

    it("lists both fields when both are invalid", () => {
        assert.throws(
            () => run(validatePagination(), { limit: "0", cursor: "zz" }),
            (err) => err.details.length === 2,
        );
    });

    it("refuses a repeated parameter (an array) instead of reading its first value", () => {
        assert.throws(() => run(validatePagination(), { limit: ["1", "2"] }), isValidationOn("limit"));
        assert.throws(() => run(validatePagination(), { cursor: ["ab", "cd"] }), isValidationOn("cursor"));
    });
});
