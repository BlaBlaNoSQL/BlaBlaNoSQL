import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { buildDemoTrips, DRIVERS, tripId } from "../lib/demoTrips.js";
import { createTripSeeder, toSearchDocument } from "../lib/tripSeeder.js";

const { BigDecimal, consistencies, Uuid } = cassandra.types;

const NOW = new Date("2026-12-09T13:30:00Z");
const [first] = buildDemoTrips(NOW);
const NIGHT = buildDemoTrips(NOW).find((t) => t.trip_id === tripId(14));

/** A trips row as the driver returns it. */
function storedRow(trip, changes = {}) {
    return {
        ...trip,
        trip_id: Uuid.fromString(trip.trip_id),
        driver_id: Uuid.fromString(trip.driver_id),
        price: BigDecimal.fromString(trip.price),
        ...changes,
    };
}

/** Fake ResultSet. */
const result = ({ rows = [], applied = true } = {}) => ({ rows, first: () => rows[0] ?? null, wasApplied: () => applied });

/**
 * Fake Cassandra client: answers each query with the handler of the first pattern it matches.
 * @param {Array<[RegExp, (params: unknown[]) => object]>} handlers
 */
function fakeClient(handlers) {
    return {
        execute: mock.fn(async (query, params) => {
            const handler = handlers.find(([pattern]) => pattern.test(query));
            return handler ? handler[1](params) : result();
        }),
        batch: mock.fn(async () => {}),
    };
}

function fakeCollection() {
    return { replaceOne: mock.fn(async () => {}), deleteOne: mock.fn(async () => {}) };
}

const queries = (client) => client.execute.mock.calls.map((c) => c.arguments[0]);

describe("tripSeeder", () => {
    describe("seed", () => {
        it("inserts a new trip by lightweight transaction, then its copies and its MongoDB document", async () => {
            const client = fakeClient([
                [/^INSERT INTO trips /, () => result({ applied: true })],
                [/^SELECT .* FROM trips /, () => result({ rows: [storedRow(first)] })],
                [/^SELECT first_name/, () => result({ rows: [{ first_name: "Dominique" }] })],
            ]);
            const collection = fakeCollection();

            assert.deepEqual(await createTripSeeder({ client, collection }).seed([first]), { created: 1, existing: 0 });

            const [insert, params, options] = client.execute.mock.calls[0].arguments;
            assert.match(insert, /^INSERT INTO trips \(trip_id, .*\) IF NOT EXISTS$/);
            assert.equal(params[0].toString(), first.trip_id);
            assert.equal(params[11].toString(), "18.50");
            assert.equal(options.serialConsistency, consistencies.serial);

            const read = client.execute.mock.calls[1].arguments[2];
            assert.equal(read.consistency, consistencies.serial);

            const [statements, batchOptions] = client.batch.mock.calls[0].arguments;
            assert.equal(batchOptions.logged, true);
            assert.equal(batchOptions.consistency, consistencies.localQuorum);
            assert.match(statements[0].query, /^INSERT INTO trips_by_route_date /);
            assert.deepEqual(statements[0].params.slice(0, 2), ["limoges", "bordeaux"]);
            assert.equal(statements[0].params[2].toString(), "2026-12-10");
            assert.match(statements[1].query, /^INSERT INTO trips_by_driver /);
            assert.equal(statements[1].params[0].toString(), DRIVERS.dominique);

            const [filter, document, mongoOptions] = collection.replaceOne.mock.calls[0].arguments;
            assert.deepEqual(filter, { _id: first.trip_id });
            assert.deepEqual(mongoOptions, { upsert: true });
            assert.equal(document.price, 18.5);
            assert.equal(document.driver.name, "Dominique");
        });

        it("keeps a trip already there and rewrites the copies from what is stored, not from the new dates", async () => {
            const stored = storedRow(first, { departure_time: new Date("2026-12-01T07:00:00Z"), seats_left: 1 });
            const client = fakeClient([
                [/^INSERT INTO trips /, () => result({ applied: false })],
                [/^SELECT .* FROM trips /, () => result({ rows: [stored] })],
                [/^SELECT first_name/, () => result({ rows: [{ first_name: "Dominique" }] })],
            ]);
            const collection = fakeCollection();

            assert.deepEqual(await createTripSeeder({ client, collection }).seed([first]), { created: 0, existing: 1 });

            const [statements] = client.batch.mock.calls[0].arguments;
            assert.equal(statements[0].params[2].toString(), "2026-12-01");
            assert.equal(statements[0].params[3], stored.departure_time);
            assert.equal(statements[0].params[9], 1);
            const document = collection.replaceOne.mock.calls[0].arguments[1];
            assert.equal(document.seatsLeft, 1);
            assert.equal(document.departureTime, stored.departure_time);
        });

        it("writes the Paris day in the key of a departure just after midnight", async () => {
            const client = fakeClient([
                [/^SELECT .* FROM trips /, () => result({ rows: [storedRow(NIGHT)] })],
                [/^SELECT first_name/, () => result({ rows: [{ first_name: "Charlie" }] })],
            ]);

            await createTripSeeder({ client, collection: fakeCollection() }).seed([NIGHT]);

            const [statements] = client.batch.mock.calls[0].arguments;
            assert.equal(statements[0].params[2].toString(), "2026-12-10");
        });

        it("reads each driver once", async () => {
            const trips = buildDemoTrips(NOW);
            const client = fakeClient([
                [
                    /^SELECT .* FROM trips /,
                    (params) => result({ rows: [storedRow(trips.find((t) => t.trip_id === params[0].toString()))] }),
                ],
                [/^SELECT first_name/, () => result({ rows: [{ first_name: "Demo" }] })],
            ]);

            await createTripSeeder({ client, collection: fakeCollection() }).seed(trips);

            assert.equal(queries(client).filter((q) => q.startsWith("SELECT first_name")).length, 3);
        });

        it("stops with a clear message when the demo accounts are not loaded", async () => {
            const client = fakeClient([[/^SELECT .* FROM trips /, () => result({ rows: [storedRow(first)] })]]);
            const collection = fakeCollection();

            await assert.rejects(
                createTripSeeder({ client, collection }).seed([first]),
                /load database\/seed-users\.cql first/,
            );
            assert.equal(client.batch.mock.callCount(), 0);
            assert.equal(collection.replaceOne.mock.callCount(), 0);
        });

        it("lets a Cassandra error through", async () => {
            const unavailable = new Error("unavailable");
            const client = fakeClient([
                [
                    /^INSERT INTO trips /,
                    () => {
                        throw unavailable;
                    },
                ],
            ]);

            await assert.rejects(createTripSeeder({ client, collection: fakeCollection() }).seed([first]), unavailable);
        });
    });

    describe("reset", () => {
        it("removes the bookings, the trip by lightweight transaction, its copies and its MongoDB document", async () => {
            const booking = { user_id: Uuid.random(), booking_id: Uuid.random(), created_at: new Date("2026-12-09T14:00:00Z") };
            const client = fakeClient([
                [/^SELECT .* FROM trips /, () => result({ rows: [storedRow(first)] })],
                [/^SELECT user_id, booking_id/, () => result({ rows: [booking] })],
            ]);
            const collection = fakeCollection();

            assert.deepEqual(await createTripSeeder({ client, collection }).reset([first.trip_id]), {
                removed: 1,
                bookings: 1,
            });

            const [bookingStatements] = client.batch.mock.calls[0].arguments;
            assert.match(bookingStatements[0].query, /^DELETE FROM bookings WHERE/);
            assert.deepEqual(bookingStatements[1].params, [booking.user_id, booking.created_at, booking.booking_id]);
            assert.ok(queries(client).includes("DELETE FROM bookings_by_trip WHERE trip_id = ?"));

            const deleteTrip = client.execute.mock.calls.find((c) => c.arguments[0].startsWith("DELETE FROM trips "));
            assert.equal(deleteTrip.arguments[0], "DELETE FROM trips WHERE trip_id = ? IF EXISTS");
            assert.equal(deleteTrip.arguments[2].serialConsistency, consistencies.serial);

            const [copyStatements] = client.batch.mock.calls[1].arguments;
            assert.deepEqual(copyStatements[0].params.slice(0, 2), ["limoges", "bordeaux"]);
            assert.equal(copyStatements[0].params[2].toString(), "2026-12-10");
            assert.match(copyStatements[1].query, /^DELETE FROM trips_by_driver /);

            assert.deepEqual(collection.deleteOne.mock.calls[0].arguments, [{ _id: first.trip_id }]);
        });

        it("still removes the MongoDB document of a trip that is not in Cassandra", async () => {
            const client = fakeClient([]);
            const collection = fakeCollection();

            assert.deepEqual(await createTripSeeder({ client, collection }).reset([first.trip_id]), {
                removed: 0,
                bookings: 0,
            });
            assert.ok(!queries(client).some((q) => q.startsWith("DELETE FROM trips ")));
            assert.equal(collection.deleteOne.mock.callCount(), 1);
        });
    });

    describe("toSearchDocument", () => {
        it("follows the trips_search model: GeoJSON [longitude, latitude], number price, dates kept", () => {
            const row = storedRow(first);
            const document = toSearchDocument(row, "Dominique");

            assert.deepEqual(document, {
                _id: first.trip_id,
                origin: { city: "Limoges", location: { type: "Point", coordinates: [1.2611, 45.8336] } },
                destination: { city: "Bordeaux", location: { type: "Point", coordinates: [-0.5792, 44.8378] } },
                departureTime: first.departure_time,
                price: 18.5,
                seatsTotal: 3,
                seatsLeft: 3,
                status: "planned",
                driver: { id: DRIVERS.dominique, name: "Dominique", rating: null, ratingCount: 0 },
                options: { pets: false, smoking: false, luggage: "medium" },
                updatedAt: NOW,
            });
        });
    });
});
