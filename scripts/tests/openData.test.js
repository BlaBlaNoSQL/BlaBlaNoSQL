import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    buildImport,
    buildTrip,
    createTripSample,
    draw,
    DRIVER_POOL,
    importId,
    isUsable,
    PASSENGER_POOL,
    priceOf,
} from "../lib/openData.js";

const UUID_V8 = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function journey(journeyId, tripId, changes = {}) {
    return {
        journeyId,
        tripId,
        departure: new Date("2026-11-03T07:10:00Z"),
        origin: { city: "Aix-en-Provence", lat: 43.582, lon: 5.375 },
        destination: { city: "Fuveau", lat: 43.448, lon: 5.556 },
        seats: 1,
        distance: 26198,
        ...changes,
    };
}

describe("openData", () => {
    describe("importId", () => {
        it("gives a version 8 UUID, the same for the same key", () => {
            assert.match(importId("trip", "abc"), UUID_V8);
            assert.equal(importId("trip", "abc"), importId("trip", "abc"));
        });

        it("gives another id for another kind or another key", () => {
            const ids = new Set([importId("trip", "abc"), importId("booking", "abc"), importId("trip", "abd")]);
            assert.equal(ids.size, 3);
        });
    });

    describe("isUsable", () => {
        it("accepts two different cities", () => {
            assert.equal(isUsable(journey("1", "t")), true);
        });

        it("refuses a journey within one city, as POST /trips does, whatever the spelling", () => {
            const within = journey("1", "t", { destination: { city: "aix en provence", lat: 43.5, lon: 5.4 } });
            assert.equal(isUsable(within), false);
        });

        it("refuses a city name without a Latin letter", () => {
            assert.equal(isUsable(journey("1", "t", { origin: { city: "—", lat: 1, lon: 1 } })), false);
        });
    });

    describe("priceOf", () => {
        it("charges 8 cents a kilometre, rounded to 50 cents", () => {
            assert.equal(priceOf(100_000), "8.00");
            assert.equal(priceOf(26_198), "2.00");
            assert.equal(priceOf(56_000), "4.50");
        });

        it("never goes under 2 €, even without a distance", () => {
            assert.equal(priceOf(1_000), "2.00");
            assert.equal(priceOf(null), "2.00");
        });
    });

    describe("createTripSample", () => {
        const journeys = Array.from({ length: 50 }, (_, i) => journey(String(i), `trip-${i % 25}`));

        it("keeps the `limit` trips with the smallest draw, with all their journeys", () => {
            const sample = createTripSample(5);
            for (const j of journeys) sample.add(j);
            const kept = sample.trips();

            const expected = Array.from({ length: 25 }, (_, i) => `trip-${i}`)
                .sort((a, b) => draw(`trip:${a}`) - draw(`trip:${b}`))
                .slice(0, 5);
            assert.deepEqual(
                kept.map((t) => t.tripId),
                expected,
            );
            assert.ok(kept.every((t) => t.journeys.length === 2));
        });

        it("keeps the same trips whatever the order of the rows", () => {
            const forward = createTripSample(5);
            const backward = createTripSample(5);
            for (const j of journeys) forward.add(j);
            for (const j of [...journeys].reverse()) backward.add(j);
            assert.deepEqual(
                forward.trips().map((t) => t.tripId),
                backward.trips().map((t) => t.tripId),
            );
        });

        it("counts a journey met twice only once", () => {
            const sample = createTripSample(1);
            sample.add(journey("1", "t"));
            sample.add(journey("1", "t"));
            assert.equal(sample.trips()[0].journeys.length, 1);
        });

        it("keeps everything when the file has fewer trips than the limit", () => {
            const sample = createTripSample(100);
            for (const j of journeys) sample.add(j);
            assert.equal(sample.trips().length, 25);
        });
    });

    describe("buildTrip", () => {
        const group = {
            tripId: "t1",
            journeys: [
                journey("2", "t1", { departure: new Date("2026-11-03T07:20:00Z"), seats: 2 }),
                journey("1", "t1", { origin: { city: "Saint-Étienne", lat: 45.4, lon: 4.3 } }),
            ],
        };

        it("makes a done trip from the earliest journey, with every journey as a confirmed booking", () => {
            const { trip, bookings } = buildTrip(group);
            assert.equal(trip.trip_id, importId("trip", "t1"));
            assert.equal(trip.origin_city, "Saint-Étienne");
            assert.equal(trip.origin_key, "saint-etienne");
            assert.equal(trip.destination_key, "fuveau");
            assert.deepEqual(trip.departure_time, new Date("2026-11-03T07:10:00Z"));
            assert.equal(trip.status, "done");
            assert.equal(trip.version, 1);
            assert.equal(trip.price, "2.00");
            assert.deepEqual(
                bookings.map((b) => [b.booking_id, b.seats, b.status]),
                [
                    [importId("booking", "1"), 1, "confirmed"],
                    [importId("booking", "2"), 2, "confirmed"],
                ],
            );
        });

        it("offers at least the seats booked, and counts the seats left from them", () => {
            const { trip } = buildTrip(group);
            assert.ok(trip.seats_total >= 3 && trip.seats_total <= 5);
            assert.equal(trip.seats_left, trip.seats_total - 3);
        });

        it("dates the trip and its bookings before the departure", () => {
            const { trip, bookings } = buildTrip(group);
            assert.ok(trip.created_at < trip.departure_time);
            for (const booking of bookings) {
                assert.ok(booking.created_at >= trip.created_at && booking.created_at < trip.departure_time);
            }
        });

        it("gives each passenger of a trip one booking only, and a driver of the drivers pool", () => {
            const crowd = { tripId: "t2", journeys: Array.from({ length: 30 }, (_, i) => journey(String(i), "t2")) };
            const { trip, bookings, accounts } = buildTrip(crowd);
            assert.equal(new Set(bookings.map((b) => b.user_id)).size, 30);
            const driver = accounts.find((a) => a.user_id === trip.driver_id);
            assert.equal(driver.role, "conducteur");
            assert.match(driver.email, /^import\.conducteur\.\d{4}@example\.test$/);
            assert.ok(accounts.filter((a) => a.role === "passager").every((a) => a.email.startsWith("import.passager.")));
        });

        it("builds the same rows every time", () => {
            assert.deepEqual(buildTrip(group), buildTrip(group));
        });

        it("leaves out a trip within one city", () => {
            const within = journey("1", "t4", { destination: { city: "Aix-en-Provence", lat: 43.5, lon: 5.4 } });
            assert.equal(buildTrip({ tripId: "t4", journeys: [within] }), null);
        });

        it("leaves out a trip whose city has no Latin letter", () => {
            assert.equal(
                buildTrip({ tripId: "t3", journeys: [journey("1", "t3", { destination: { city: "—", lat: 1, lon: 1 } })] }),
                null,
            );
        });
    });

    describe("buildImport", () => {
        it("lists each account once and counts the trips left out", () => {
            const sample = [
                { tripId: "a", journeys: [journey("1", "a")] },
                { tripId: "b", journeys: [journey("2", "b")] },
                { tripId: "c", journeys: [journey("3", "c", { origin: { city: "!!", lat: 1, lon: 1 } })] },
            ];
            const rows = buildImport(sample);
            assert.equal(rows.trips.length, 2);
            assert.equal(rows.bookings.length, 2);
            assert.equal(rows.skipped, 1);
            assert.equal(new Set(rows.users.map((u) => u.user_id)).size, rows.users.length);
        });
    });

    it("keeps the pools of generated accounts fixed", () => {
        assert.equal(DRIVER_POOL, 1000);
        assert.equal(PASSENGER_POOL, 4000);
    });
});
