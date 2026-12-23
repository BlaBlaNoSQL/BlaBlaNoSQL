import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AXES, BULK_SEATS, buildBulkTrips, buildRaceTrip, buildUsers, DAY_OFFSETS } from "../lib/loadFixtures.js";
import { DRIVERS } from "../lib/demoTrips.js";
import { TRIP_COLUMNS } from "../../backend/models/tripStatements.js";
import { loadTripId, RACE_TRIP_ID, userEmail, userId } from "../lib/userLoad.js";
import { cityKey, parisDay, parisDayAfter } from "../../backend/utils/tripKeys.js";

const NOW = new Date("2026-12-09T10:30:00Z");
const CITY_NAMES = {
    alpha: "Test-Alpha",
    bravo: "Test-Bravo",
    charlie: "Test-Charlie",
    delta: "Test-Delta",
    echo: "Test-Echo",
};

describe("buildBulkTrips", () => {
    const trips = buildBulkTrips(NOW, 60);

    it("returns the requested number of rows, with exactly the trip columns", () => {
        assert.equal(trips.length, 60);
        for (const trip of trips) assert.deepEqual(Object.keys(trip).sort(), [...TRIP_COLUMNS].sort());
    });

    it("returns nothing for a count of 0", () => {
        assert.deepEqual(buildBulkTrips(NOW, 0), []);
    });

    it("gives unique ids, numbered from 1", () => {
        assert.equal(new Set(trips.map((t) => t.trip_id)).size, 60);
        trips.forEach((trip, i) => assert.equal(trip.trip_id, loadTripId(i + 1)));
    });

    it("sets seats, status and version", () => {
        for (const trip of trips) {
            assert.equal(trip.seats_total, BULK_SEATS);
            assert.equal(trip.seats_left, BULK_SEATS);
            assert.equal(trip.status, "planned");
            assert.equal(trip.version, 1);
            assert.equal(trip.created_at, NOW);
        }
    });

    it("covers every axis, with the keys of the cities", () => {
        for (const [from, to] of AXES) {
            const found = trips.filter((t) => t.origin_city === CITY_NAMES[from] && t.destination_city === CITY_NAMES[to]);
            assert.ok(found.length > 0, `no trip on ${from} -> ${to}`);
            for (const trip of found) {
                assert.equal(trip.origin_key, cityKey(CITY_NAMES[from]));
                assert.equal(trip.destination_key, cityKey(CITY_NAMES[to]));
            }
        }
    });

    it("covers every day offset, counted from the Paris day of the loading", () => {
        const days = new Set(trips.map((t) => parisDay(t.departure_time)));
        assert.deepEqual(
            [...days].sort(),
            DAY_OFFSETS.map((offset) => parisDayAfter(NOW, offset)),
        );
    });

    it("only uses cities reserved to the test, so that no demo or real trip is found by the searches", () => {
        for (const trip of [...trips, buildRaceTrip(NOW, 5)]) {
            assert.match(trip.origin_city, /^Test-/);
            assert.match(trip.destination_city, /^Test-/);
        }
    });

    it("leaves in the future, with a driver of the demo accounts", () => {
        const drivers = Object.values(DRIVERS);
        for (const trip of trips) {
            assert.ok(trip.departure_time.getTime() > NOW.getTime());
            assert.ok(drivers.includes(trip.driver_id));
        }
    });

    it("writes the price as a valid decimal text", () => {
        for (const trip of trips) {
            assert.equal(typeof trip.price, "string");
            assert.match(trip.price, /^\d+(\.\d+)?$/);
            assert.ok(Number(trip.price) > 0);
        }
    });
});

describe("buildRaceTrip", () => {
    it("is the Test-Alpha to Test-Foxtrot trip of the race, tomorrow, with the given seats", () => {
        const trip = buildRaceTrip(NOW, 5);
        assert.deepEqual(Object.keys(trip).sort(), [...TRIP_COLUMNS].sort());
        assert.equal(trip.trip_id, RACE_TRIP_ID);
        assert.equal(trip.seats_total, 5);
        assert.equal(trip.seats_left, 5);
        assert.equal(trip.origin_city, "Test-Alpha");
        assert.equal(trip.destination_city, "Test-Foxtrot");
        assert.equal(trip.origin_key, cityKey("Test-Alpha"));
        assert.equal(trip.destination_key, cityKey("Test-Foxtrot"));
        assert.equal(parisDay(trip.departure_time), parisDayAfter(NOW, 1));
        assert.equal(trip.status, "planned");
        assert.equal(trip.version, 1);
        assert.match(trip.price, /^\d+(\.\d+)?$/);
    });
});

describe("buildUsers", () => {
    const users = buildUsers(25, NOW);

    it("returns the requested number of users, none for 0", () => {
        assert.equal(users.length, 25);
        assert.deepEqual(buildUsers(0, NOW), []);
    });

    it("uses the fixed ids and the reserved e-mail domain", () => {
        users.forEach((user, i) => {
            assert.equal(user.user_id, userId(i + 1));
            assert.equal(user.email, userEmail(i + 1));
            assert.ok(user.email.endsWith("@load.test"));
            assert.equal(user.created_at, NOW);
        });
    });

    it("never repeats an e-mail or an id", () => {
        assert.equal(new Set(users.map((u) => u.email)).size, 25);
        assert.equal(new Set(users.map((u) => u.user_id)).size, 25);
    });

    it("has no bcrypt hash, so nobody can log in", () => {
        for (const user of users) {
            assert.equal(typeof user.password_hash, "string");
            assert.ok(user.password_hash.length > 0);
            assert.ok(!user.password_hash.startsWith("$2"));
        }
    });

    it("gives every user a first and a last name", () => {
        for (const user of users) {
            assert.ok(user.first_name.length > 0);
            assert.ok(user.last_name.length > 0);
        }
    });
});
