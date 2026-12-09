import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateCreateBooking, validateListMyBookings } from "../../middlewares/validateBooking.js";
import { AppError } from "../../utils/AppError.js";

const VALID_TRIP_ID = "11111111-1111-4111-8111-111111111111";

describe("validateCreateBooking", () => {
    it("defaults seats to 1 when body is empty and strips unknown fields", () => {
        const req = { params: { id: VALID_TRIP_ID }, body: { extra: "ignored" } };
        let nextCalled = false;

        validateCreateBooking(req, {}, () => {
            nextCalled = true;
        });

        assert.equal(nextCalled, true);
        assert.deepEqual(req.body, { seats: 1 });
    });

    it("accepts a positive integer for seats", () => {
        const req = { params: { id: VALID_TRIP_ID }, body: { seats: 3 } };
        let nextCalled = false;

        validateCreateBooking(req, {}, () => {
            nextCalled = true;
        });

        assert.equal(nextCalled, true);
        assert.deepEqual(req.body, { seats: 3 });
    });

    it("rejects an invalid trip UUID with 400 VALIDATION_ERROR", () => {
        const req = { params: { id: "not-a-uuid" }, body: { seats: 1 } };

        assert.throws(
            () => validateCreateBooking(req, {}, () => {}),
            (err) =>
                err instanceof AppError &&
                err.status === 400 &&
                err.code === "VALIDATION_ERROR" &&
                err.details[0].field === "id",
        );
    });

    for (const invalidSeats of [0, -2, 1.5, "2", null, true]) {
        it(`rejects invalid seats value ${JSON.stringify(invalidSeats)} with 400`, () => {
            const req = { params: { id: VALID_TRIP_ID }, body: { seats: invalidSeats } };

            assert.throws(
                () => validateCreateBooking(req, {}, () => {}),
                (err) =>
                    err instanceof AppError &&
                    err.status === 400 &&
                    err.code === "VALIDATION_ERROR" &&
                    err.details[0].field === "seats",
            );
        });
    }
});

describe("validateListMyBookings", () => {
    it("defaults limit to 20 and cursor to undefined when query is empty", () => {
        const req = { query: {} };
        let nextCalled = false;

        validateListMyBookings(req, {}, () => {
            nextCalled = true;
        });

        assert.equal(nextCalled, true);
        assert.deepEqual(req.pagination, { limit: 20, cursor: undefined });
    });

    it("accepts a valid limit and hexadecimal cursor", () => {
        const req = { query: { limit: "10", cursor: "0001ab23ef" } };
        let nextCalled = false;

        validateListMyBookings(req, {}, () => {
            nextCalled = true;
        });

        assert.equal(nextCalled, true);
        assert.deepEqual(req.pagination, { limit: 10, cursor: "0001ab23ef" });
    });

    for (const invalidLimit of ["0", "51", "-1", "abc", "1.5"]) {
        it(`rejects invalid limit ${JSON.stringify(invalidLimit)} with 400`, () => {
            const req = { query: { limit: invalidLimit } };

            assert.throws(
                () => validateListMyBookings(req, {}, () => {}),
                (err) =>
                    err instanceof AppError &&
                    err.status === 400 &&
                    err.code === "VALIDATION_ERROR" &&
                    err.details[0].field === "limit",
            );
        });
    }

    for (const invalidCursor of ["", "   ", "zzz", "not-hex!"]) {
        it(`rejects non-hex cursor ${JSON.stringify(invalidCursor)} with 400`, () => {
            const req = { query: { cursor: invalidCursor } };

            assert.throws(
                () => validateListMyBookings(req, {}, () => {}),
                (err) =>
                    err instanceof AppError &&
                    err.status === 400 &&
                    err.code === "VALIDATION_ERROR" &&
                    err.details[0].field === "cursor",
            );
        });
    }
});
