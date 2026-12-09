import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { cityKey, createTripService, SEARCH_LIMIT, toParisDay } from "../../services/trip.service.js";

const DRIVER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-12-09T10:00:00Z");

const INPUT = {
    origin: { city: "  Limoges ", lat: 45.83, lon: 1.26 },
    destination: { city: "Saint-Étienne", lat: 45.44, lon: 4.39 },
    departureTime: "2026-12-17T23:30:00Z",
    price: 18.5,
    seatsTotal: 3,
};

const item = (id, price, seatsLeft) => ({ id, price, seatsLeft });
const outage = () => new cassandra.errors.NoHostAvailableError({});

function service(trips) {
    return createTripService({ trips, now: () => NOW });
}

describe("tripService", () => {
    describe("cityKey", () => {
        it("gives the same key whatever the case, accents and separators", () => {
            assert.equal(cityKey("Saint-Étienne"), "saint-etienne");
            assert.equal(cityKey("  saint etienne "), "saint-etienne");
            assert.equal(cityKey("SAINT--ÉTIENNE"), "saint-etienne");
        });
    });

    describe("toParisDay", () => {
        it("uses the Paris day, not the UTC one", () => {
            assert.equal(toParisDay(new Date("2026-12-17T23:30:00Z")), "2026-12-18");
            assert.equal(toParisDay(new Date("2026-07-17T21:30:00Z")), "2026-07-17"); // summer time: 23:30 in Paris
        });
    });

    describe("publish", () => {
        it("stores a planned trip with every seat left, owned by the driver", async () => {
            const insert = mock.fn(async () => {});
            const trip = await service({ insert }).publish(DRIVER_ID, INPUT);

            assert.match(trip.id, /^[0-9a-f-]{36}$/);
            assert.equal(trip.driverId, DRIVER_ID);
            assert.equal(trip.origin.city, "Limoges");
            assert.equal(trip.departureTime, "2026-12-17T23:30:00.000Z");
            assert.equal(trip.seatsLeft, 3);
            assert.equal(trip.status, "planned");
            assert.deepEqual(trip.options, { pets: null, smoking: null, luggage: null });
            assert.equal(trip.createdAt, NOW.toISOString());
            assert.deepEqual(insert.mock.calls[0].arguments, [
                trip,
                { originKey: "limoges", destinationKey: "saint-etienne", day: "2026-12-18" },
            ]);
        });

        it("keeps the options that were given", async () => {
            const trip = await service({ insert: async () => {} }).publish(DRIVER_ID, {
                ...INPUT,
                options: { pets: false, luggage: "large" },
            });
            assert.deepEqual(trip.options, { pets: false, smoking: null, luggage: "large" });
        });

        it("answers 503 when Cassandra is down", async (t) => {
            t.mock.method(console, "error", () => {});
            const trips = { insert: async () => Promise.reject(outage()) };
            await assert.rejects(service(trips).publish(DRIVER_ID, INPUT), (err) => err.status === 503);
        });
    });

    describe("getById", () => {
        it("returns the trip", async () => {
            const trip = { id: "t1" };
            assert.equal(await service({ findById: async () => trip }).getById("t1"), trip);
        });

        it("answers 404 TRIP_NOT_FOUND for an unknown trip", async () => {
            await assert.rejects(
                service({ findById: async () => null }).getById("t1"),
                (err) => err.status === 404 && err.code === "TRIP_NOT_FOUND",
            );
        });
    });

    describe("search", () => {
        const QUERY = { from: "saint etienne", to: "LIMOGES", date: "2026-12-18", sort: "departureTime" };

        it("reads the partition of the normalized cities and the given day", async () => {
            const findByRouteAndDay = mock.fn(async () => []);
            assert.deepEqual(await service({ findByRouteAndDay }).search(QUERY), []);
            assert.deepEqual(findByRouteAndDay.mock.calls[0].arguments[0], {
                originKey: "saint-etienne",
                destinationKey: "limoges",
                day: "2026-12-18",
            });
        });

        it("filters on the maximum price and the minimum seats left, both inclusive", async () => {
            const rows = [item("a", 10, 1), item("b", 20, 2), item("c", 30, 3), item("d", 15, 0)];
            const trips = { findByRouteAndDay: async () => rows };
            const ids = await service(trips).search({ ...QUERY, priceMax: 20, seatsMin: 1 });
            assert.deepEqual(
                ids.map((t) => t.id),
                ["a", "b"],
            );
        });

        it("sorts by price when asked, keeping the departure order between equal prices", async () => {
            const rows = [item("a", 20, 1), item("b", 10, 1), item("c", 20, 1)];
            const result = await service({ findByRouteAndDay: async () => rows }).search({ ...QUERY, sort: "price" });
            assert.deepEqual(
                result.map((t) => t.id),
                ["b", "a", "c"],
            );
        });

        it(`sends at most ${SEARCH_LIMIT} trips`, async () => {
            const rows = Array.from({ length: SEARCH_LIMIT + 10 }, (_, i) => item(String(i), 10, 1));
            assert.equal((await service({ findByRouteAndDay: async () => rows }).search(QUERY)).length, SEARCH_LIMIT);
        });
    });
});
