import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isIsoDateTime } from "../../utils/isIsoDateTime.js";

describe("isIsoDateTime", () => {
    it("accepts a full date-time in UTC or with an offset", () => {
        for (const value of [
            "2026-12-18T17:42:05Z",
            "2026-12-18T17:42:05.123Z",
            "2026-12-18T17:42Z",
            "2026-12-18T18:42:05+01:00",
            "2026-12-18T12:42:05-05:00",
        ]) {
            assert.equal(isIsoDateTime(value), true, value);
        }
    });

    it("refuses a time without zone, which the server would read in its own time zone", () => {
        assert.equal(isIsoDateTime("2026-12-18T23:30:00"), false);
    });

    it("refuses a bare date, a number, a Date, an extended year and an impossible date", () => {
        for (const value of [
            "2026-12-18",
            1_766_000_000_000,
            new Date("2026-12-18T17:42:05Z"),
            "+275760-09-13T00:00:00Z",
            "2026-13-40T25:00:00Z",
            "yesterday",
            undefined,
        ]) {
            assert.equal(isIsoDateTime(value), false, String(value));
        }
    });
});
