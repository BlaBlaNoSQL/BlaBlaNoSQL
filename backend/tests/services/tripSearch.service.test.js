import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { MongoServerSelectionError } from "mongodb";
import { searchCacheKey } from "../../models/searchCache.model.js";
import {
    createTripSearchService,
    NEARBY_RADIUS_KM_DEFAULT,
    NEARBY_RADIUS_KM_MAX,
    SEARCH_LIMIT_MAX,
} from "../../services/tripSearch.service.js";

const TRIP_ID = "6f1c2b9e-8a4d-4c1e-9f3a-2b7d5e8c1a40";
const DRIVER_ID = "0b8e4f6a-3c2d-4e1f-8a7b-9c5d6e2f1a3b";
// 09/12/2026 at 18:00 in Paris: a search on 18/12 starts at midnight, one on 09/12 starts now
const NOW = new Date("2026-12-09T17:00:00.000Z");
const DOC = {
    _id: TRIP_ID,
    origin: { city: "Limoges", location: { type: "Point", coordinates: [1.2611, 45.8336] } },
    destination: { city: "Bordeaux", location: { type: "Point", coordinates: [-0.5792, 44.8378] } },
    departureTime: new Date("2026-12-18T17:30:00.000Z"),
    price: 18.5,
    seatsTotal: 3,
    seatsLeft: 2,
    status: "planned",
    driver: { id: DRIVER_ID, name: "Camille", rating: 4.8, ratingCount: 37 },
    options: { pets: false, luggage: "medium" },
};
const ITEM = {
    id: TRIP_ID,
    origin: { city: "Limoges", lat: 45.8336, lon: 1.2611 },
    destination: { city: "Bordeaux", lat: 44.8378, lon: -0.5792 },
    departureTime: "2026-12-18T17:30:00.000Z",
    price: 18.5,
    seatsTotal: 3,
    seatsLeft: 2,
    status: "planned",
    driver: { id: DRIVER_ID, name: "Camille", rating: 4.8, ratingCount: 37 },
    options: { pets: false, smoking: null, luggage: "medium" },
};
const ASK = { from: "Limoges", to: "Bordeaux", date: "2026-12-18" };

/** In-memory Redis cache, and a query model returning `docs`. */
function setup({ docs = [DOC], cache } = {}) {
    const store = new Map();
    const fakeCache = cache ?? {
        get: mock.fn(async (key) => (store.has(key) ? JSON.parse(store.get(key)) : null)),
        set: mock.fn(async (key, value) => void store.set(key, JSON.stringify(value))),
    };
    const query = {
        findByRoute: mock.fn(async () => docs),
        findNearby: mock.fn(async () => docs.map((doc) => ({ ...doc, distanceMeters: 1234.5 }))),
    };
    const service = createTripSearchService({ query, cache: fakeCache, now: () => NOW });
    return { cache: fakeCache, query, service, store };
}

const quiet = (t) => t.mock.method(console, "error", () => {});

describe("tripSearchService.search (Q11)", () => {
    it("searches the Paris day of the date, returns items of the contract", async () => {
        const { query, service } = setup();

        assert.deepEqual(await service.search({ ...ASK, priceMax: 20, pets: false }), [ITEM]);

        assert.deepEqual(query.findByRoute.mock.calls[0].arguments[0], {
            from: "Limoges",
            to: "Bordeaux",
            sort: "departureTime",
            limit: SEARCH_LIMIT_MAX,
            // 18/12 in Paris (winter time, UTC+1): from 17/12 23:00 UTC to 18/12 23:00 UTC
            after: new Date("2026-12-17T23:00:00.000Z"),
            before: new Date("2026-12-18T23:00:00.000Z"),
            priceMax: 20,
            pets: false,
        });
    });

    it("on today's date, starts now: trips already gone are not offered", async () => {
        const { query, service } = setup();
        await service.search({ ...ASK, date: "2026-12-09" });
        const { after, before } = query.findByRoute.mock.calls[0].arguments[0];
        assert.deepEqual(after, NOW);
        assert.deepEqual(before, new Date("2026-12-09T23:00:00.000Z"));
    });

    it("follows summer time (UTC+2)", async () => {
        const { query, service } = setup();
        await service.search({ ...ASK, date: "2027-07-14" });
        assert.deepEqual(query.findByRoute.mock.calls[0].arguments[0].after, new Date("2027-07-13T22:00:00.000Z"));
    });

    it("serves the second identical search from the cache, kept under search:<hash>", async () => {
        const { cache, query, service, store } = setup();

        const first = await service.search(ASK);
        const second = await service.search({ date: "2026-12-18", to: "Bordeaux", from: "Limoges" });

        assert.deepEqual(second, first);
        assert.equal(query.findByRoute.mock.callCount(), 1);
        assert.equal(cache.set.mock.callCount(), 1);
        assert.deepEqual(
            [...store.keys()],
            [searchCacheKey({ from: "limoges", to: "bordeaux", date: "2026-12-18", sort: "departureTime", limit: 50 })],
        );
    });

    it("shares the entry between spellings of a city, but not between other criteria", async () => {
        const { query, service } = setup();
        await service.search(ASK);
        await service.search({ ...ASK, from: "  LIMOGES " });
        await service.search({ ...ASK, sort: "price" });
        await service.search({ ...ASK, seatsMin: 2 });
        assert.equal(query.findByRoute.mock.callCount(), 3);
    });

    it("keys the cache on the city sent to MongoDB, never on cityKey", async () => {
        const { query, service } = setup({ docs: [] });
        // cityKey would drop the Greek letters and give "paris": the empty answer must not be served for "Paris"
        await service.search({ ...ASK, from: "Paris Αθήνα" });
        await service.search({ ...ASK, from: "Paris" });
        // equal for the collation, but not once lowercased: two entries, never a wrong answer
        await service.search({ ...ASK, from: "Saint-Étienne" });
        await service.search({ ...ASK, from: "saint etienne" });
        assert.equal(query.findByRoute.mock.callCount(), 4);
    });

    it("refuses with 400, before any read, an unknown sort or a limit that is not an integer", async () => {
        const { cache, query, service } = setup();
        for (const criteria of [
            { sort: "distance" },
            { sort: "__proto__" },
            { limit: Number.NaN },
            { limit: 2.5 },
            { limit: "20" },
        ]) {
            await assert.rejects(service.search({ ...ASK, ...criteria }), { status: 400, code: "VALIDATION_ERROR" });
        }
        assert.equal(query.findByRoute.mock.callCount() + cache.get.mock.callCount(), 0);
    });

    it("trims the cities sent to MongoDB", async () => {
        const { query, service } = setup();
        await service.search({ ...ASK, from: "  Saint-Étienne ", to: "Lyon " });
        const { from, to } = query.findByRoute.mock.calls[0].arguments[0];
        assert.deepEqual([from, to], ["Saint-Étienne", "Lyon"]);
    });

    it("returns and caches an empty list", async () => {
        const { query, service } = setup({ docs: [] });
        assert.deepEqual(await service.search(ASK), []);
        assert.deepEqual(await service.search(ASK), []);
        assert.equal(query.findByRoute.mock.callCount(), 1);
    });

    it("bounds the limit between 1 and SEARCH_LIMIT_MAX, before the cache key", async () => {
        const sent = [];
        for (const limit of [0, 1, 20, 50, 51, 1000]) {
            const { query, service } = setup();
            await service.search({ ...ASK, limit });
            sent.push(query.findByRoute.mock.calls[0].arguments[0].limit);
        }
        assert.deepEqual(sent, [1, 1, 20, 50, 50, 50]);

        // 51 and 1000 ask for the same results: one entry
        const { query, service } = setup();
        await service.search({ ...ASK, limit: 51 });
        await service.search({ ...ASK, limit: 1000 });
        assert.equal(query.findByRoute.mock.callCount(), 1);
    });

    it("fills absent options with null and keeps a driver without review", async () => {
        const doc = { ...DOC, options: undefined, driver: { id: DRIVER_ID, name: "Sam", rating: null, ratingCount: 0 } };
        const { service } = setup({ docs: [doc] });
        const [item] = await service.search(ASK);
        assert.deepEqual(item.options, { pets: null, smoking: null, luggage: null });
        assert.deepEqual(item.driver, { id: DRIVER_ID, name: "Sam", rating: null, ratingCount: 0 });
    });

    it("searches without the cache when Redis fails, logged", async (t) => {
        const logError = quiet(t);
        const cache = {
            get: mock.fn(async () => Promise.reject(new Error("down"))),
            set: mock.fn(async () => Promise.reject(new Error("down"))),
        };
        const { query, service } = setup({ cache });

        assert.deepEqual(await service.search(ASK), [ITEM]);
        assert.equal(query.findByRoute.mock.callCount(), 1);
        assert.ok(
            logError.mock.calls.some((call) => /^Search cache: read of search:[0-9a-f]{64} skipped$/.test(call.arguments[0])),
        );
        assert.ok(
            logError.mock.calls.some((call) => /^Search cache: write of search:[0-9a-f]{64} skipped$/.test(call.arguments[0])),
        );
    });

    it("answers 503 when MongoDB is down, and caches nothing", async (t) => {
        quiet(t);
        const { cache, query, service } = setup();
        query.findByRoute.mock.mockImplementation(async () => Promise.reject(new MongoServerSelectionError("no server", {})));

        await assert.rejects(service.search(ASK), { status: 503 });
        assert.equal(cache.set.mock.callCount(), 0);
    });

    it("lets a broken query through as is (500)", async () => {
        const { query, service } = setup();
        query.findByRoute.mock.mockImplementation(async () => Promise.reject(new TypeError("bug")));
        await assert.rejects(service.search(ASK), TypeError);
    });
});

describe("tripSearchService.nearby (Q12)", () => {
    const POINT = { lat: 45.8336, lon: 1.2611 };

    it("searches around the point from now, default radius, with distanceKm", async () => {
        const { query, service } = setup();

        assert.deepEqual(await service.nearby({ ...POINT, minRating: 4 }), [{ ...ITEM, distanceKm: 1.23 }]);

        assert.deepEqual(query.findNearby.mock.calls[0].arguments[0], {
            ...POINT,
            radiusKm: NEARBY_RADIUS_KM_DEFAULT,
            sort: "departureTime",
            limit: SEARCH_LIMIT_MAX,
            after: NOW,
            minRating: 4,
        });
    });

    it("limits to the Paris day when a date is given", async () => {
        const { query, service } = setup();
        await service.nearby({ ...POINT, date: "2026-12-18" });
        const { after, before } = query.findNearby.mock.calls[0].arguments[0];
        assert.deepEqual([after, before], [new Date("2026-12-17T23:00:00.000Z"), new Date("2026-12-18T23:00:00.000Z")]);
    });

    it("bounds the radius and the limit, and never uses the cache", async () => {
        const { cache, query, service } = setup();
        await service.nearby({ ...POINT, radiusKm: 500, limit: 0 });
        const { radiusKm, limit } = query.findNearby.mock.calls[0].arguments[0];
        assert.deepEqual([radiusKm, limit], [NEARBY_RADIUS_KM_MAX, 1]);
        assert.equal(cache.get.mock.callCount() + cache.set.mock.callCount(), 0);
    });

    it("refuses with 400, before any read, a point, a radius, a sort or a limit MongoDB would fail on", async () => {
        const { query, service } = setup();
        for (const [criteria, field] of [
            [{ lat: 91 }, "lat"],
            [{ lat: Number.NaN }, "lat"],
            [{ lon: -181 }, "lon"],
            [{ lon: undefined }, "lon"],
            [{ radiusKm: 0 }, "radiusKm"],
            [{ radiusKm: -5 }, "radiusKm"],
            [{ radiusKm: Number.POSITIVE_INFINITY }, "radiusKm"],
            [{ sort: "distance" }, "sort"],
            [{ limit: Number.NaN }, "limit"],
        ]) {
            await assert.rejects(service.nearby({ ...POINT, ...criteria }), (err) => {
                assert.equal(err.status, 400);
                assert.equal(err.details[0].field, field);
                return true;
            });
        }
        assert.equal(query.findNearby.mock.callCount(), 0);
    });

    it("returns an empty list, and 503 when MongoDB is down", async (t) => {
        quiet(t);
        assert.deepEqual(await setup({ docs: [] }).service.nearby(POINT), []);
        const { query, service } = setup();
        query.findNearby.mock.mockImplementation(async () => Promise.reject(new MongoServerSelectionError("no server", {})));
        await assert.rejects(service.nearby(POINT), { status: 503 });
    });
});
