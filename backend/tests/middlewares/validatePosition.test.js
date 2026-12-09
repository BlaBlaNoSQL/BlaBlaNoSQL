import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SPEED_MAX_KMH, validatePositionRange, validateRecordPosition } from "../../middlewares/validatePosition.js";

/** Runs a middleware; returns the request when next() is called. */
function run(middleware, req) {
    let called = false;
    middleware(req, {}, () => (called = true));
    assert.ok(called);
    return req;
}

/** Fields named in the details of the 400. */
function invalidFields(middleware, req) {
    try {
        middleware(req, {}, () => {});
    } catch (err) {
        assert.equal(err.status, 400);
        assert.equal(err.code, "VALIDATION_ERROR");
        return err.details.map((d) => d.field);
    }
    assert.fail("expected a 400");
}

const POINT = { lat: 45.8336, lon: 1.2611 };

describe("validateRecordPosition", () => {
    it("accepts a point with only its coordinates, and drops unknown fields", () => {
        const req = run(validateRecordPosition, { body: { ...POINT, progress: 1, tripId: "other" } });
        assert.deepEqual(req.body, { ...POINT, speed: undefined, ts: undefined });
    });

    it("accepts the bounds and a time with a time zone", () => {
        run(validateRecordPosition, { body: { lat: -90, lon: 180, speed: 0, ts: "2026-12-01T11:00:00+01:00" } });
        run(validateRecordPosition, { body: { lat: 90, lon: -180, speed: SPEED_MAX_KMH } });
    });

    for (const [label, change, field] of [
        ["a missing latitude", { lat: undefined }, "lat"],
        ["a latitude out of bounds", { lat: 90.1 }, "lat"],
        ["a longitude given as text", { lon: "1.26" }, "lon"],
        ["a negative speed", { speed: -1 }, "speed"],
        ["a speed above the maximum", { speed: SPEED_MAX_KMH + 1 }, "speed"],
        ["a time without time zone", { ts: "2026-12-18T10:00:00" }, "ts"],
        ["a time that does not exist", { ts: "2026-02-30T10:00:00Z" }, "ts"],
        ["a time far in the future", { ts: "2099-12-18T10:00:00Z" }, "ts"],
    ]) {
        it(`refuses ${label}`, () => {
            assert.deepEqual(invalidFields(validateRecordPosition, { body: { ...POINT, ...change } }), [field]);
        });
    }
});

describe("validatePositionRange", () => {
    it("accepts no range at all", () => {
        assert.deepEqual(run(validatePositionRange, { query: {} }).query, { from: undefined, to: undefined });
    });

    it("accepts a range of 7 UTC days and ignores unknown parameters", () => {
        const query = { from: "2026-12-01T00:00:00Z", to: "2026-12-07T23:59:59Z", limit: "5" };
        assert.deepEqual(run(validatePositionRange, { query }).query, { from: query.from, to: query.to });
    });

    it("refuses a range over 8 UTC days, even shorter than 7 x 24 h", () => {
        const query = { from: "2026-12-01T12:00:00Z", to: "2026-12-08T00:00:00Z" };
        assert.deepEqual(invalidFields(validatePositionRange, { query }), ["from"]);
    });

    it("refuses `from` after `to`", () => {
        const query = { from: "2026-12-02T00:00:00Z", to: "2026-12-01T00:00:00Z" };
        assert.deepEqual(invalidFields(validatePositionRange, { query }), ["from"]);
    });

    it("counts up to now when only `from` is given", () => {
        assert.deepEqual(invalidFields(validatePositionRange, { query: { from: "2020-01-01T00:00:00Z" } }), ["from"]);
    });

    it("refuses a malformed or repeated date", () => {
        assert.deepEqual(invalidFields(validatePositionRange, { query: { from: "yesterday" } }), ["from"]);
        const repeated = { to: ["2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"] };
        assert.deepEqual(invalidFields(validatePositionRange, { query: repeated }), ["to"]);
    });
});
