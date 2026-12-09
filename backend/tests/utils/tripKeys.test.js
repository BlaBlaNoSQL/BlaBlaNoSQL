import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cityKey, parisDay, parisDayAfter, parisTime } from "../../utils/tripKeys.js";

describe("tripKeys", () => {
    describe("cityKey", () => {
        for (const [city, key] of [
            ["Limoges", "limoges"],
            ["Saint-Étienne", "saint-etienne"],
            ["  saint   etienne ", "saint-etienne"],
            ["SAINT-ÉTIENNE", "saint-etienne"],
            ["L'Haÿ-les-Roses", "l-hay-les-roses"],
            ["Aix-en-Provence (13)", "aix-en-provence-13"],
            ["Œuilly", "oeuilly"],
            ["Łódź", "lodz"],
            ["Straße", "strasse"],
            ["Ærø", "aero"],
            ["ﬁgeac", "figeac"],
            ["Ｐａｒｉｓ", "paris"],
        ]) {
            it(`gives ${JSON.stringify(key)} for ${JSON.stringify(city)}`, () => {
                assert.equal(cityKey(city), key);
            });
        }

        it("gives the same key to the spellings a passenger may type", () => {
            assert.equal(cityKey("Saint Étienne"), cityKey("saint-etienne"));
        });

        for (const city of ["", "   ", " — ", "!!!"]) {
            it(`refuses ${JSON.stringify(city)}, which would give an empty partition key`, () => {
                assert.throws(() => cityKey(city), RangeError);
            });
        }
    });

    describe("parisDay", () => {
        it("keeps a departure at 00:30 in Paris on its Paris day, not the UTC one", () => {
            assert.equal(parisDay(new Date("2026-12-17T23:30:00Z")), "2026-12-18");
        });

        it("uses the summer offset (UTC+2)", () => {
            assert.equal(parisDay(new Date("2026-07-17T22:30:00Z")), "2026-07-18");
            assert.equal(parisDay(new Date("2026-07-17T21:30:00Z")), "2026-07-17");
        });
    });

    describe("parisTime", () => {
        it("reads the time on the Paris clock in winter (UTC+1)", () => {
            assert.equal(parisTime("2026-12-18", "08:00").toISOString(), "2026-12-18T07:00:00.000Z");
        });

        it("reads the time on the Paris clock in summer (UTC+2)", () => {
            assert.equal(parisTime("2026-07-18", "08:00").toISOString(), "2026-07-18T06:00:00.000Z");
        });

        it("handles the days of the time change", () => {
            assert.equal(parisTime("2027-03-28", "12:00").toISOString(), "2027-03-28T10:00:00.000Z");
            assert.equal(parisTime("2026-10-25", "12:00").toISOString(), "2026-10-25T11:00:00.000Z");
        });

        it("refuses a time skipped by the change to summer time, instead of moving it", () => {
            assert.throws(() => parisTime("2027-03-28", "02:30"), RangeError);
        });

        for (const [day, time] of [
            ["2027-02-30", "10:00"],
            ["2027-04-31", "10:00"],
            ["2027-03-10", "25:00"],
            ["2027-03-10", "10:60"],
            ["2027-03-10", "ab:cd"],
        ]) {
            it(`refuses ${day} ${time}, which does not exist, instead of rolling it over`, () => {
                assert.throws(() => parisTime(day, time), RangeError);
            });
        }

        it("takes the second of two identical times on the change to winter time", () => {
            assert.equal(parisTime("2026-10-25", "02:30").toISOString(), "2026-10-25T01:30:00.000Z");
        });

        it("gives back the same day through parisDay, even just after midnight", () => {
            assert.equal(parisDay(parisTime("2026-12-18", "00:15")), "2026-12-18");
        });
    });

    describe("parisDayAfter", () => {
        it("counts from the Paris day of the instant", () => {
            assert.equal(parisDayAfter(new Date("2026-12-17T23:30:00Z"), 0), "2026-12-18");
            assert.equal(parisDayAfter(new Date("2026-12-17T23:30:00Z"), 1), "2026-12-19");
        });

        it("crosses the end of a month and of a year", () => {
            assert.equal(parisDayAfter(new Date("2026-12-30T12:00:00Z"), 3), "2027-01-02");
        });
    });
});
