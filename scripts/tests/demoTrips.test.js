import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildDemoTrips, DEMO_TRIP_IDS, DRIVERS, tripId } from "../lib/demoTrips.js";
import { cityKey, parisDay } from "../../backend/utils/tripKeys.js";

const NOW = new Date("2026-12-09T13:30:00Z");
const trips = buildDemoTrips(NOW);

describe("demo trips", () => {
    it("has fixed, distinct ids, the same as the ones --reset removes", () => {
        const ids = trips.map((t) => t.trip_id);
        assert.equal(new Set(ids).size, trips.length);
        assert.deepEqual(ids, DEMO_TRIP_IDS);
        assert.equal(tripId(7), "d1000000-0000-4000-8000-000000000007");
    });

    it("gives the same ids whatever the loading day, so that loading again creates no duplicate", () => {
        const later = buildDemoTrips(new Date("2027-01-20T08:00:00Z"));
        assert.deepEqual(
            later.map((t) => t.trip_id),
            trips.map((t) => t.trip_id),
        );
    });

    it("starts every trip at version 1, like a published trip", () => {
        assert.ok(trips.every((t) => t.version === 1));
    });

    it("dates every trip after the loading instant", () => {
        for (const trip of trips) assert.ok(trip.departure_time > NOW, `${trip.trip_id} departs before loading`);
    });

    it("uses the demo drivers only", () => {
        const drivers = new Set(Object.values(DRIVERS));
        for (const trip of trips) assert.ok(drivers.has(trip.driver_id));
        assert.ok(new Set(trips.map((t) => t.driver_id)).size >= 3);
    });

    it("stores the city keys the API will search with", () => {
        for (const trip of trips) {
            assert.equal(trip.origin_key, cityKey(trip.origin_city));
            assert.equal(trip.destination_key, cityKey(trip.destination_city));
        }
        assert.ok(trips.some((t) => t.origin_key === "saint-etienne"));
    });

    it("starts with every seat free and a valid price", () => {
        for (const trip of trips) {
            assert.equal(trip.seats_left, trip.seats_total);
            assert.ok(trip.seats_total >= 1);
            assert.match(trip.price, /^\d+\.\d{2}$/);
            assert.equal(trip.status, "planned");
            assert.ok(["small", "medium", "large"].includes(trip.luggage));
        }
    });

    it("puts several trips on the same axis and day, with different prices and seats, for the search filters", () => {
        const parisLyon = trips.filter(
            (t) => t.origin_key === "paris" && t.destination_key === "lyon" && parisDay(t.departure_time) === "2026-12-10",
        );
        assert.equal(parisLyon.length, 3);
        assert.equal(new Set(parisLyon.map((t) => t.price)).size, 3);
        assert.equal(new Set(parisLyon.map((t) => t.seats_left)).size, 3);
    });

    it("keeps a 00:30 departure on its Paris day, the day before in UTC", () => {
        const night = trips.find((t) => t.trip_id === tripId(14));
        assert.equal(night.departure_time.toISOString(), "2026-12-09T23:30:00.000Z");
        assert.equal(parisDay(night.departure_time), "2026-12-10");
    });

    it("gives coordinates inside France", () => {
        for (const trip of trips) {
            for (const [lat, lon] of [
                [trip.origin_lat, trip.origin_lon],
                [trip.destination_lat, trip.destination_lon],
            ]) {
                assert.ok(lat > 41 && lat < 51.5 && lon > -5.5 && lon < 10, `${trip.trip_id}: ${lat}, ${lon}`);
            }
        }
    });
});
