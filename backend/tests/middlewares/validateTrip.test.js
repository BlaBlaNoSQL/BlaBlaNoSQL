import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    validateListMyTrips,
    validateNearbyTrips,
    validatePublishTrip,
    validateSearchTrips,
    validateTripId,
    validateUpdateTrip,
} from "../../middlewares/validateTrip.js";

const VALID_TRIP = {
    origin: { city: "Limoges", lat: 45.83, lon: 1.26 },
    destination: { city: "Bordeaux", lat: 44.84, lon: -0.58 },
    departureTime: "2099-12-18T08:00:00Z",
    price: 0,
    seatsTotal: 1,
};

/** Runs a middleware; returns the request when next() is called, throws the AppError otherwise. */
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

describe("validatePublishTrip", () => {
    it("accepts a valid trip and drops unknown fields", () => {
        const req = run(validatePublishTrip, { body: { ...VALID_TRIP, seatsLeft: 99, driverId: "someone" } });
        assert.deepEqual(Object.keys(req.body).sort(), [
            "departureTime",
            "destination",
            "options",
            "origin",
            "price",
            "seatsTotal",
        ]);
        assert.equal(req.body.seatsLeft, undefined);
    });

    it("accepts the bounds: price 0 and 1000 with 2 decimals, 1 and 8 seats", () => {
        for (const [price, seatsTotal] of [
            [0, 1],
            [1000, 8],
            [18.5, 3],
            [999.99, 4],
        ]) {
            run(validatePublishTrip, { body: { ...VALID_TRIP, price, seatsTotal } });
        }
    });

    it("refuses the same city as origin and destination, whatever its spelling", () => {
        const destination = { ...VALID_TRIP.destination, city: "  LIMOGES " };
        assert.deepEqual(invalidFields(validatePublishTrip, { body: { ...VALID_TRIP, destination } }), ["destination"]);
    });

    it("accepts options", () => {
        run(validatePublishTrip, { body: { ...VALID_TRIP, options: { pets: true, smoking: false, luggage: "large" } } });
    });

    it("refuses an empty body with a detail per required field", () => {
        assert.deepEqual(invalidFields(validatePublishTrip, { body: {} }), [
            "origin",
            "destination",
            "departureTime",
            "price",
            "seatsTotal",
        ]);
    });

    for (const [label, change, field] of [
        ["a latitude out of bounds", { origin: { ...VALID_TRIP.origin, lat: 91 } }, "origin"],
        ["a longitude out of bounds", { destination: { ...VALID_TRIP.destination, lon: -181 } }, "destination"],
        ["a blank city", { origin: { ...VALID_TRIP.origin, city: "  " } }, "origin"],
        ["a city of 101 characters", { origin: { ...VALID_TRIP.origin, city: "a".repeat(101) } }, "origin"],
        ["a city without Latin letter nor digit", { origin: { ...VALID_TRIP.origin, city: "???" } }, "origin"],
        ["a departure in the past", { departureTime: "2020-01-01T08:00:00Z" }, "departureTime"],
        ["a departure without time zone", { departureTime: "2099-12-18T08:00:00" }, "departureTime"],
        ["a departure that is not a date", { departureTime: "2099-13-45T08:00:00Z" }, "departureTime"],
        ["a departure on a day that does not exist", { departureTime: "2099-02-30T08:00:00Z" }, "departureTime"],
        ["a departure at 24:00", { departureTime: "2099-12-18T24:00:00Z" }, "departureTime"],
        ["a negative price", { price: -1 }, "price"],
        ["a price given as text", { price: "10" }, "price"],
        ["a price above the maximum", { price: 1000.01 }, "price"],
        ["a price written by JavaScript in scientific notation", { price: 1e21 }, "price"],
        ["a price with 3 decimals", { price: 10.555 }, "price"],
        ["a price too small to write plainly", { price: 0.0000001 }, "price"],
        ["0 seats", { seatsTotal: 0 }, "seatsTotal"],
        ["9 seats", { seatsTotal: 9 }, "seatsTotal"],
        ["more seats than a CQL int holds", { seatsTotal: 2 ** 31 }, "seatsTotal"],
        ["a decimal number of seats", { seatsTotal: 1.5 }, "seatsTotal"],
        ["an unknown luggage size", { options: { luggage: "huge" } }, "options"],
        ["pets given as text", { options: { pets: "yes" } }, "options"],
    ]) {
        it(`refuses ${label}`, () => {
            assert.deepEqual(invalidFields(validatePublishTrip, { body: { ...VALID_TRIP, ...change } }), [field]);
        });
    }
});

describe("validateTripId", () => {
    it("accepts a UUID", () => {
        run(validateTripId, { params: { id: "11111111-1111-4111-8111-111111111111" } });
    });

    it("refuses anything else with 400", () => {
        assert.deepEqual(invalidFields(validateTripId, { params: { id: "1 OR 1=1" } }), ["id"]);
    });
});

describe("validateSearchTrips", () => {
    const QUERY = { from: "Limoges", to: "Bordeaux", date: "2026-12-18" };

    it("converts the filters and defaults the sort to departureTime", () => {
        const req = run(validateSearchTrips, { query: { ...QUERY, priceMax: "20.5", seatsMin: "2", page: "3" } });
        assert.deepEqual(req.query, { ...QUERY, priceMax: 20.5, seatsMin: 2, sort: "departureTime" });
    });

    it("leaves the optional filters out when absent", () => {
        const req = run(validateSearchTrips, { query: QUERY });
        assert.equal(req.query.priceMax, undefined);
        assert.equal(req.query.seatsMin, undefined);
    });

    it("refuses a search without route nor date", () => {
        assert.deepEqual(invalidFields(validateSearchTrips, { query: {} }), ["from", "to", "date"]);
    });

    for (const [label, change, field] of [
        ["an impossible date", { date: "2026-02-31" }, "date"],
        ["a date in another format", { date: "18/12/2026" }, "date"],
        ["a negative maximum price", { priceMax: "-1" }, "priceMax"],
        ["0 seats", { seatsMin: "0" }, "seatsMin"],
        ["a repeated parameter", { from: ["Limoges", "Paris"] }, "from"],
        ["an unknown sort", { sort: "rating" }, "sort"],
        ["a filter that needs MongoDB", { minRating: "4" }, "minRating"],
    ]) {
        it(`refuses ${label}`, () => {
            assert.deepEqual(invalidFields(validateSearchTrips, { query: { ...QUERY, ...change } }), [field]);
        });
    }
});

describe("validateUpdateTrip", () => {
    const VALID_ID = "11111111-1111-4111-8111-111111111111";

    it("accepts a partial update, drops unknown fields and omits absent keys", () => {
        const req = run(validateUpdateTrip, {
            params: { id: VALID_ID },
            body: { price: 22.5, status: "cancelled", driverId: "hijack" },
        });
        assert.deepEqual(req.body, { price: 22.5, status: "cancelled" });
    });

    it("accepts a full update with distinct origin and destination", () => {
        const req = run(validateUpdateTrip, {
            params: { id: VALID_ID },
            body: { ...VALID_TRIP, status: "planned", options: { pets: false, smoking: false, luggage: "medium" } },
        });
        assert.equal(req.body.status, "planned");
        assert.equal(req.body.origin.city, "Limoges");
    });

    it("refuses an invalid trip UUID", () => {
        assert.deepEqual(invalidFields(validateUpdateTrip, { params: { id: "bad-id" }, body: { price: 10 } }), ["id"]);
    });

    it("refuses an empty update body or a body with only unknown fields", () => {
        assert.deepEqual(invalidFields(validateUpdateTrip, { params: { id: VALID_ID }, body: {} }), ["body"]);
        assert.deepEqual(invalidFields(validateUpdateTrip, { params: { id: VALID_ID }, body: { unknown: 1 } }), ["body"]);
    });

    it("refuses identical origin and destination cities when both are provided", () => {
        const body = {
            origin: VALID_TRIP.origin,
            destination: { ...VALID_TRIP.destination, city: "limoges" },
        };
        assert.deepEqual(invalidFields(validateUpdateTrip, { params: { id: VALID_ID }, body }), ["destination"]);
    });

    for (const [label, body, field] of [
        ["an unknown status", { status: "archived" }, "status"],
        ["a negative price", { price: -5 }, "price"],
        ["0 seatsTotal", { seatsTotal: 0 }, "seatsTotal"],
        ["a past departureTime", { departureTime: "2020-01-01T08:00:00Z" }, "departureTime"],
        ["invalid options", { options: { luggage: "xxl" } }, "options"],
    ]) {
        it(`refuses ${label}`, () => {
            assert.deepEqual(invalidFields(validateUpdateTrip, { params: { id: VALID_ID }, body }), [field]);
        });
    }
});

describe("validateNearbyTrips", () => {
    const NEARBY = { lat: "45.8336", lon: "1.2611", radiusKm: "25" };

    it("converts coordinates, radius and optional filters, defaulting sort to departureTime", () => {
        const req = run(validateNearbyTrips, {
            query: { ...NEARBY, date: "2026-12-18", priceMax: "30.5", seatsMin: "2", sort: "price", extra: "ignored" },
        });
        assert.deepEqual(req.query, {
            lat: 45.8336,
            lon: 1.2611,
            radiusKm: 25,
            date: "2026-12-18",
            priceMax: 30.5,
            seatsMin: 2,
            sort: "price",
        });
    });

    it("accepts negative coordinates and leaves optional filters undefined", () => {
        const req = run(validateNearbyTrips, { query: { lat: "-33.8688", lon: "-151.2093", radiusKm: "100" } });
        assert.equal(req.query.lat, -33.8688);
        assert.equal(req.query.lon, -151.2093);
        assert.equal(req.query.radiusKm, 100);
        assert.equal(req.query.date, undefined);
        assert.equal(req.query.sort, "departureTime");
    });

    it("refuses missing required parameters", () => {
        assert.deepEqual(invalidFields(validateNearbyTrips, { query: {} }), ["lat", "lon", "radiusKm"]);
    });

    for (const [label, change, field] of [
        ["lat out of bounds", { lat: "91" }, "lat"],
        ["non-numeric lat", { lat: "abc" }, "lat"],
        ["lon out of bounds", { lon: "-181" }, "lon"],
        ["radiusKm equal to 0", { radiusKm: "0" }, "radiusKm"],
        ["radiusKm negative", { radiusKm: "-5" }, "radiusKm"],
        ["radiusKm above max (100)", { radiusKm: "101" }, "radiusKm"],
        ["invalid optional date", { date: "2026-02-31" }, "date"],
        ["negative priceMax", { priceMax: "-1" }, "priceMax"],
        ["0 seatsMin", { seatsMin: "0" }, "seatsMin"],
        ["unknown sort", { sort: "rating" }, "sort"],
        ["unsupported MongoDB filter", { minRating: "4" }, "minRating"],
    ]) {
        it(`refuses ${label}`, () => {
            assert.deepEqual(invalidFields(validateNearbyTrips, { query: { ...NEARBY, ...change } }), [field]);
        });
    }
});

describe("validateListMyTrips", () => {
    it("defaults limit to 20 and cursor to undefined", () => {
        const req = run(validateListMyTrips, { query: {} });
        assert.deepEqual(req.pagination, { limit: 20, cursor: undefined });
    });

    it("accepts a valid limit and hexadecimal cursor", () => {
        const req = run(validateListMyTrips, { query: { limit: "15", cursor: "00ab12ff" } });
        assert.deepEqual(req.pagination, { limit: 15, cursor: "00ab12ff" });
    });

    it("refuses out-of-range limit and non-hex cursor", () => {
        assert.deepEqual(invalidFields(validateListMyTrips, { query: { limit: "51", cursor: "zzz" } }), ["limit", "cursor"]);
    });
});
