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

    it("refuses a date or a time that does not exist, which JavaScript would move to the next day", () => {
        for (const value of [
            "2026-02-29T10:00:00Z",
            "2026-02-30T10:00:00Z",
            "2026-04-31T10:00:00Z",
            "2026-00-10T10:00:00Z",
            "2026-12-00T10:00:00Z",
            "2026-12-18T24:00:00Z",
            "2026-12-18T23:60:00Z",
            "2026-12-18T23:59:60Z",
            "2026-12-18T23:59:59+24:00",
            "2026-12-18T23:59:59+01:60",
        ]) {
            assert.equal(isIsoDateTime(value), false, value);
        }
    });

    it("accepts the last day of each month, 29 February of a leap year and the time limits", () => {
        for (const value of [
            "2028-02-29T00:00:00Z",
            "2000-02-29T12:00:00Z",
            "2026-01-31T23:59:59.999Z",
            "2026-04-30T00:00Z",
            "2026-12-31T23:59:59-23:59",
        ]) {
            assert.equal(isIsoDateTime(value), true, value);
        }
    });

    it("applies the leap years of years 0 to 99 as written, not as 1900 to 1999", () => {
        assert.equal(isIsoDateTime("0004-02-29T00:00:00Z"), true);
        assert.equal(isIsoDateTime("0000-02-29T00:00:00Z"), true);
        assert.equal(isIsoDateTime("1900-02-29T00:00:00Z"), false);
    });
});
