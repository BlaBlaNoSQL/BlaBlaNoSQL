import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { buildImport } from "../lib/openData.js";
import { createOpenDataImporter } from "../lib/openDataImporter.js";

const { consistencies, Uuid } = cassandra.types;

const HASH = "$2b$12$fakefakefakefakefakefuFakeFakeFakeFakeFakeFakeFakeFakeFa";
const ROWS = buildImport([
    {
        tripId: "t1",
        journeys: [
            {
                journeyId: "1",
                tripId: "t1",
                departure: new Date("2026-11-03T07:10:00Z"),
                origin: { city: "Aix-en-Provence", lat: 43.582, lon: 5.375 },
                destination: { city: "Fuveau", lat: 43.448, lon: 5.556 },
                seats: 2,
                distance: 26198,
            },
        ],
    },
]);
const [DRIVER, PASSENGER] = ROWS.users;
const [BOOKING] = ROWS.bookings;

const result = ({ rows = [], applied = true } = {}) => ({ rows, first: () => rows[0] ?? null, wasApplied: () => applied });

/** Fake Cassandra client: answers each query with the handler of the first pattern it matches, applied otherwise. */
function fakeClient(handlers = []) {
    return {
        execute: mock.fn(async (query, params) => {
            const handler = handlers.find(([pattern]) => pattern.test(query));
            return handler ? handler[1](params) : result();
        }),
    };
}

function fakeSeeder() {
    return { seed: mock.fn(async (trips) => ({ created: trips.length, existing: 0 })) };
}

const calls = (client, pattern) => client.execute.mock.calls.filter((c) => pattern.test(c.arguments[0]));

describe("openDataImporter", () => {
    it("creates the accounts, then the trips, then the bookings, and counts what it created", async () => {
        const client = fakeClient();
        const tripSeeder = fakeSeeder();
        const order = [];
        client.execute = mock.fn(async (query) => {
            order.push(query.split(" ")[2]);
            return result();
        });
        tripSeeder.seed = mock.fn(async (trips) => {
            order.push("trips (seeder)");
            return { created: trips.length, existing: 0 };
        });

        const counts = await createOpenDataImporter({ client, tripSeeder, passwordHash: HASH }).run(ROWS);

        assert.deepEqual(counts, {
            users: { created: 2, existing: 0 },
            trips: { created: 1, existing: 0 },
            bookings: { created: 1, existing: 0 },
        });
        // Accounts run at the same time: only the phases are in order
        const phase = (table) => (table.startsWith("users") ? 0 : table.startsWith("trips") ? 1 : 2);
        assert.deepEqual(order.map(phase), [0, 0, 0, 0, 1, 2, 2, 2]);
        assert.deepEqual(order.slice(5), ["bookings_by_trip", "bookings", "bookings_by_user"]);
        assert.deepEqual(tripSeeder.seed.mock.calls[0].arguments, [ROWS.trips, { concurrency: 16 }]);
    });

    it("registers an account by two lightweight transactions, active, with the shared password hash", async () => {
        const client = fakeClient();
        await createOpenDataImporter({ client, tripSeeder: fakeSeeder(), passwordHash: HASH }).run({
            ...ROWS,
            bookings: [],
        });

        const [user] = calls(client, /^INSERT INTO users \(/);
        assert.match(user.arguments[0], /IF NOT EXISTS$/);
        assert.deepEqual(user.arguments[1].slice(1, 5), [DRIVER.email, "conducteur", DRIVER.first_name, DRIVER.last_name]);
        assert.equal(user.arguments[2].serialConsistency, consistencies.serial);

        const [login] = calls(client, /^INSERT INTO users_by_email/);
        assert.match(login.arguments[0], /'active'\) IF NOT EXISTS$/);
        assert.deepEqual(login.arguments[1], [DRIVER.email, Uuid.fromString(DRIVER.user_id), HASH, "conducteur"]);
    });

    it("counts an account already there, and goes on", async () => {
        const client = fakeClient([
            [/^INSERT INTO users \(/, () => result({ applied: false })],
            [/^INSERT INTO users_by_email/, ([, id]) => result({ applied: false, rows: [{ user_id: id }] })],
        ]);
        const counts = await createOpenDataImporter({ client, tripSeeder: fakeSeeder(), passwordHash: HASH }).run(ROWS);
        assert.deepEqual(counts.users, { created: 0, existing: 2 });
    });

    it("stops when a generated email already belongs to another account", async () => {
        const client = fakeClient([
            [/^INSERT INTO users_by_email/, () => result({ applied: false, rows: [{ user_id: Uuid.random() }] })],
        ]);
        await assert.rejects(
            createOpenDataImporter({ client, tripSeeder: fakeSeeder(), passwordHash: HASH }).run(ROWS),
            /is already the email of another account/,
        );
    });

    it("writes a booking as Q13 does: two lightweight transactions, then bookings_by_user", async () => {
        const client = fakeClient();
        await createOpenDataImporter({ client, tripSeeder: fakeSeeder(), passwordHash: HASH }).run({ ...ROWS, users: [] });

        const [byTrip] = calls(client, /^INSERT INTO bookings_by_trip/);
        assert.match(byTrip.arguments[0], /IF NOT EXISTS$/);
        assert.deepEqual(byTrip.arguments[1].slice(3), [
            PASSENGER.first_name,
            PASSENGER.last_name,
            2,
            "confirmed",
            BOOKING.created_at,
        ]);
        const [booking] = calls(client, /^INSERT INTO bookings \(/);
        assert.match(booking.arguments[0], /IF NOT EXISTS$/);
        assert.equal(booking.arguments[2].serialConsistency, consistencies.serial);
        const [byUser] = calls(client, /^INSERT INTO bookings_by_user/);
        assert.doesNotMatch(byUser.arguments[0], /IF NOT EXISTS/);
        assert.deepEqual(byUser.arguments[1].slice(1), [
            BOOKING.created_at,
            Uuid.fromString(BOOKING.booking_id),
            Uuid.fromString(BOOKING.trip_id),
            2,
            "confirmed",
        ]);
    });

    it("copies into bookings_by_user the values of a booking already there", async () => {
        const kept = { seats: 2, status: "cancelled", created_at: new Date("2026-11-01T10:00:00Z") };
        const client = fakeClient([[/^INSERT INTO bookings \(/, () => result({ applied: false, rows: [kept] })]]);
        const counts = await createOpenDataImporter({ client, tripSeeder: fakeSeeder(), passwordHash: HASH }).run({
            ...ROWS,
            users: [],
        });

        assert.deepEqual(counts.bookings, { created: 0, existing: 1 });
        const [byUser] = calls(client, /^INSERT INTO bookings_by_user/);
        assert.deepEqual(byUser.arguments[1][1], kept.created_at);
        assert.equal(byUser.arguments[1][5], "cancelled");
    });
});
