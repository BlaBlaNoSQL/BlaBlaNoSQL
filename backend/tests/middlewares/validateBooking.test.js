import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateCancelBooking, validateCreateBooking, validateListMyBookings } from "../../middlewares/validateBooking.js";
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

    it("accepts a valid limit and cursor", () => {
        const req = { query: { limit: "10", cursor: "0a1b2c3d" } };
        let nextCalled = false;

        validateListMyBookings(req, {}, () => {
            nextCalled = true;
        });

        assert.equal(nextCalled, true);
        assert.deepEqual(req.pagination, { limit: 10, cursor: "0a1b2c3d" });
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

    for (const invalidCursor of ["   ", "", "not-hex!", "0a1b 2c", "a".repeat(513)]) {
        it(`rejects invalid cursor ${JSON.stringify(invalidCursor.slice(0, 12))} with 400`, () => {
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

describe("validateCancelBooking", () => {
    it("lets a booking uuid through, in any case", () => {
        for (const id of ["44444444-4444-4444-8444-444444444444", "ABCDEF00-4444-4444-8444-444444444444"]) {
            let called = false;
            validateCancelBooking({ params: { id } }, {}, () => (called = true));
            assert.equal(called, true);
        }
    });

    it("refuses anything else with 400 VALIDATION_ERROR", () => {
        for (const id of ["not-a-uuid", "", undefined, "44444444-4444-4444-8444-44444444444"]) {
            assert.throws(
                () => validateCancelBooking({ params: { id } }, {}, () => {}),
                (err) => err instanceof AppError && err.status === 400 && err.details[0].field === "id",
            );
        }
    });
});
