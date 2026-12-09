import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseRpcDateTime, readJourneys, splitCsvLine, toJourney } from "../lib/rpcCsv.js";

// Header and two rows in the form of the monthly files of data.gouv.fr (2026-11.csv), shortened to fictional values
const HEADER =
    '"journey_id";"trip_id";"journey_start_datetime";"journey_start_date";"journey_start_time";"journey_start_lon";' +
    '"journey_start_lat";"journey_start_insee";"journey_start_department";"journey_start_town";"journey_start_towngroup";' +
    '"journey_start_country";"journey_end_datetime";"journey_end_date";"journey_end_time";"journey_end_lon";' +
    '"journey_end_lat";"journey_end_insee";"journey_end_department";"journey_end_town";"journey_end_towngroup";' +
    '"journey_end_country";"passenger_seats";"operator_class";"journey_distance";"journey_duration";"has_incentive"';
const row = ({
    journey = 1,
    trip = "t1",
    start = "Aix-en-Provence",
    end = "Fuveau",
    seats = 1,
    when = "2026-11-01T08:10:00+0100",
} = {}) =>
    `${journey};"${trip}";"${when}";"2026-11-01";"08:10:00";5.375;43.582;"13001";"13";"${start}";"Métropole d'Aix";` +
    `"France";"2026-11-01T08:40:00+0100";"2026-11-01";"08:40:00";5.556;43.448;"13040";"13";"${end}";"Métropole d'Aix";` +
    `"France";${seats};"C";26198;21;"NON"`;

async function collect(lines) {
    const journeys = [];
    for await (const journey of readJourneys(lines)) journeys.push(journey);
    return journeys;
}

describe("rpcCsv", () => {
    describe("splitCsvLine", () => {
        it("splits on semicolons and removes the quotes", () => {
            assert.deepEqual(splitCsvLine('12;"a";"b c";4.5;""'), ["12", "a", "b c", "4.5", ""]);
        });

        it("keeps a semicolon inside quotes and reads a doubled quote as one", () => {
            assert.deepEqual(splitCsvLine('"a;b";"le ""Clos""";3'), ["a;b", 'le "Clos"', "3"]);
        });
    });

    describe("parseRpcDateTime", () => {
        it("reads the offset written without a colon", () => {
            assert.equal(parseRpcDateTime("2026-11-01T08:10:00+0100").toISOString(), "2026-11-01T07:10:00.000Z");
            assert.equal(parseRpcDateTime("2026-07-01T08:10:00+0200").toISOString(), "2026-07-01T06:10:00.000Z");
        });

        for (const text of ["", "2026-11-01", "2026-11-01 08:10:00", "2026-13-45T08:10:00+0100"]) {
            it(`refuses ${JSON.stringify(text)}`, () => {
                assert.equal(parseRpcDateTime(text), null);
            });
        }
    });

    describe("readJourneys", () => {
        it("reads the columns by their names in the header", async () => {
            const [journey] = await collect([HEADER, row({ seats: 2 })]);
            assert.deepEqual(journey, {
                journeyId: "1",
                tripId: "t1",
                departure: new Date("2026-11-01T07:10:00Z"),
                origin: { city: "Aix-en-Provence", lat: 43.582, lon: 5.375 },
                destination: { city: "Fuveau", lat: 43.448, lon: 5.556 },
                seats: 2,
                distance: 26198,
            });
        });

        it("gives null for a row that cannot make a trip, and goes on", async () => {
            const journeys = await collect([HEADER, row({ end: "" }), row({ seats: 0 }), row({ when: "?" }), "", row()]);
            assert.deepEqual(
                journeys.map((j) => j?.journeyId ?? null),
                [null, null, null, "1"],
            );
        });

        it("accepts Windows line breaks", async () => {
            const [journey] = await collect([`${HEADER}\r`, `${row()}\r`]);
            assert.equal(journey.destination.city, "Fuveau");
        });

        it("refuses a file that is not a file of the register", async () => {
            await assert.rejects(collect(['"a";"b"', "1;2"]), /not a file of the Registre de preuve de covoiturage/);
        });
    });

    it("toJourney leaves out a row without coordinates", () => {
        const record = {
            journey_id: "1",
            trip_id: "t",
            journey_start_datetime: "2026-11-01T08:10:00+0100",
            journey_start_lat: "",
            journey_start_lon: "5.3",
            journey_start_town: "Aix",
            journey_end_lat: "43.4",
            journey_end_lon: "5.5",
            journey_end_town: "Fuveau",
            passenger_seats: "1",
            journey_distance: "100",
        };
        assert.equal(toJourney(record), null);
    });
});
