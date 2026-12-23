import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { buildDemoTrips, DRIVERS, tripId } from "../lib/demoTrips.js";
import { copyStatements, INSERT_TRIP_IF_ABSENT } from "../../backend/models/tripStatements.js";
import { parisDay } from "../../backend/utils/tripKeys.js";
import { toSearchDocument } from "../lib/searchDocument.js";
import { createTripSeeder } from "../lib/tripSeeder.js";

const { BigDecimal, consistencies, LocalDate, Long, Uuid } = cassandra.types;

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
    return { bulkWrite: mock.fn(async () => {}), deleteOne: mock.fn(async () => {}) };
}

/** The write of the MongoDB copy, made by the rebuild (lib/mongoReindexer.js): one conditional updateOne per trip. */
function mongoWrite(collection, call = 0) {
    const [[{ updateOne }]] = collection.bulkWrite.mock.calls[call].arguments;
    return { ...updateOne, document: updateOne.update[0].$replaceWith.$mergeObjects[0].$literal };
}

const queries = (client) => client.execute.mock.calls.map((c) => c.arguments[0]);

describe("tripSeeder", () => {
    describe("seed", () => {
        it("loads every trip when several are loaded at the same time", async () => {
            const trips = buildDemoTrips(NOW);
            const client = fakeClient([
                [
                    /^SELECT .* FROM trips /,
                    ([id]) => result({ rows: [storedRow(trips.find((t) => t.trip_id === id.toString()))] }),
                ],
                [/^SELECT first_name/, () => result({ rows: [{ first_name: "Dominique" }] })],
            ]);
            const collection = fakeCollection();

            assert.deepEqual(await createTripSeeder({ client, collection }).seed(trips, { concurrency: 4 }), {
                created: trips.length,
                existing: 0,
            });
            const ids = collection.bulkWrite.mock.calls.map((_, call) => mongoWrite(collection, call).filter._id);
            assert.equal(new Set(ids).size, trips.length);
        });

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

            const { filter, upsert, document } = mongoWrite(collection);
            assert.equal(filter._id, first.trip_id);
            assert.equal(upsert, true);
            assert.equal(document.price, 18.5);
            assert.equal(document.version, 1);
            assert.equal(document.driver.name, "Dominique");
        });

        it("publishes with the statements of the API model (issue #94), the trips row being kept if there", async () => {
            const row = storedRow(first);
            const client = fakeClient([
                [/^INSERT INTO trips /, () => result({ applied: true })],
                [/^SELECT .* FROM trips /, () => result({ rows: [row] })],
                [/^SELECT first_name/, () => result({ rows: [{ first_name: "Dominique" }] })],
            ]);
            await createTripSeeder({ client, collection: fakeCollection() }).seed([first]);

            assert.equal(client.execute.mock.calls[0].arguments[0], INSERT_TRIP_IF_ABSENT);
            const [statements] = client.batch.mock.calls[0].arguments;
            // Day of the partition computed here, independently of the loader: the Paris day of the departure
            const expected = copyStatements(row, LocalDate.fromString(parisDay(row.departure_time)));
            assert.deepEqual(statements, expected);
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
            const { document } = mongoWrite(collection);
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

        it("copies to MongoDB the driver rating of user_rating, through the rebuild (issue #94)", async () => {
            const client = fakeClient([
                [/^SELECT .* FROM trips /, () => result({ rows: [storedRow(first)] })],
                [/^SELECT first_name/, () => result({ rows: [{ first_name: "Dominique" }] })],
                [
                    /^SELECT rating_sum, rating_count FROM user_rating/,
                    () => result({ rows: [{ rating_sum: Long.fromNumber(9), rating_count: Long.fromNumber(2) }] }),
                ],
            ]);
            const collection = fakeCollection();
            await createTripSeeder({ client, collection }).seed([first]);

            const read = client.execute.mock.calls.find((c) => c.arguments[0].includes("FROM user_rating"));
            assert.deepEqual(read.arguments[1].slice(1), ["driver"]);
            const { document, filter } = mongoWrite(collection);
            assert.deepEqual(document.driver, { id: first.driver_id, name: "Dominique", rating: 4.5, ratingCount: 2 });
            // Same conditional write as the rebuild: never over a newer or deleted copy
            assert.deepEqual(filter.status, { $ne: "deleted" });
        });

        it("stops with a clear message when the demo accounts are not loaded", async () => {
            const client = fakeClient([[/^SELECT .* FROM trips /, () => result({ rows: [storedRow(first)] })]]);
            const collection = fakeCollection();

            await assert.rejects(
                createTripSeeder({ client, collection }).seed([first]),
                /load database\/seed-users\.cql first/,
            );
            assert.equal(client.batch.mock.callCount(), 0);
            assert.equal(collection.bulkWrite.mock.callCount(), 0);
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
        const TRIP = Uuid.fromString(first.trip_id);
        const USER = Uuid.random();
        const BOOKING_DELETE = "DELETE FROM bookings WHERE booking_id = ? IF EXISTS";
        const BY_USER_DELETE = "DELETE FROM bookings_by_user WHERE user_id = ? AND created_at = ? AND booking_id = ?";

        /** Fake client and collection that write every step, in order, in one log. */
        function loggedFakes(passengers, bookingsOfUser, loneBookingFound = true) {
            const log = [];
            const client = fakeClient([
                [/^SELECT .* FROM trips /, () => result({ rows: [storedRow(first)] })],
                [/^SELECT user_id, booking_id FROM bookings_by_trip/, () => result({ rows: passengers })],
                [/^SELECT created_at, booking_id, trip_id FROM bookings_by_user/, () => result({ rows: bookingsOfUser })],
                [/^DELETE FROM bookings WHERE booking_id = \? IF EXISTS$/, () => result({ applied: loneBookingFound })],
            ]);
            const execute = client.execute;
            client.execute = mock.fn(async (query, params, options) => {
                log.push(query);
                return execute(query, params, options);
            });
            client.batch = mock.fn(async (statements) => log.push(`BATCH ${statements.map((st) => st.query).join(" + ")}`));
            const collection = fakeCollection();
            collection.deleteOne = mock.fn(async () => log.push("MONGO deleteOne"));
            return { client, collection, log };
        }

        it("removes the copies and the MongoDB document before the trips row, which goes last", async () => {
            const { client, collection, log } = loggedFakes([], []);

            assert.deepEqual(await createTripSeeder({ client, collection }).reset([first.trip_id]), {
                removed: 1,
                bookings: 0,
                reviews: 0,
                ratings: 0,
            });

            const steps = log.filter((entry) => !entry.startsWith("SELECT"));
            assert.deepEqual(steps, [
                "DELETE FROM bookings_by_trip WHERE trip_id = ?",
                steps[1],
                "MONGO deleteOne",
                "DELETE FROM trips WHERE trip_id = ? IF EXISTS",
            ]);
            assert.match(steps[1], /^BATCH DELETE FROM trips_by_route_date .* \+ DELETE FROM trips_by_driver /);

            const [copyStatements] = client.batch.mock.calls[0].arguments;
            assert.deepEqual(copyStatements[0].params.slice(0, 2), ["limoges", "bordeaux"]);
            assert.equal(copyStatements[0].params[2].toString(), "2026-12-10");
            const deleteTrip = client.execute.mock.calls.find((c) => c.arguments[0].startsWith("DELETE FROM trips "));
            assert.equal(deleteTrip.arguments[2].serialConsistency, consistencies.serial);
            assert.deepEqual(collection.deleteOne.mock.calls[0].arguments, [{ _id: first.trip_id }]);
        });

        it("removes the older bookings of a passenger who booked again, with the keys read in bookings_by_user", async () => {
            const older = { created_at: new Date("2026-12-09T14:00:00Z"), booking_id: Uuid.random(), trip_id: TRIP };
            const current = { created_at: new Date("2026-12-09T15:00:00Z"), booking_id: Uuid.random(), trip_id: TRIP };
            const otherTrip = {
                created_at: new Date("2026-12-09T16:00:00Z"),
                booking_id: Uuid.random(),
                trip_id: Uuid.random(),
            };
            // bookings_by_trip still holds the date of the first booking: the key must not come from there
            const passenger = { user_id: USER, booking_id: current.booking_id, created_at: older.created_at };
            const { client, collection } = loggedFakes([passenger], [older, current, otherTrip]);

            assert.deepEqual(await createTripSeeder({ client, collection }).reset([first.trip_id]), {
                removed: 1,
                bookings: 2,
                reviews: 0,
                ratings: 0,
            });

            // bookings by lightweight transaction, then bookings_by_user, one booking after the other
            const deletes = client.execute.mock.calls
                .filter((c) => /^DELETE FROM bookings(_by_user)? WHERE/.test(c.arguments[0]))
                .map((c) => [c.arguments[0], c.arguments[1], c.arguments[2].serialConsistency]);
            assert.deepEqual(deletes, [
                [BOOKING_DELETE, [older.booking_id], consistencies.serial],
                [BY_USER_DELETE, [USER, older.created_at, older.booking_id], undefined],
                [BOOKING_DELETE, [current.booking_id], consistencies.serial],
                [BY_USER_DELETE, [USER, current.created_at, current.booking_id], undefined],
            ]);
            // never in a BATCH: bookings.status is written by lightweight transactions
            const batched = client.batch.mock.calls.flatMap((c) => c.arguments[0].map((st) => st.query));
            assert.ok(!batched.some((q) => q.startsWith("DELETE FROM bookings")));
        });

        it("deletes and counts a booking written in bookings but not yet in bookings_by_user", async () => {
            const passenger = { user_id: USER, booking_id: Uuid.random() };
            const { client, collection } = loggedFakes([passenger], []);

            assert.deepEqual(await createTripSeeder({ client, collection }).reset([first.trip_id]), {
                removed: 1,
                bookings: 1,
                reviews: 0,
                ratings: 0,
            });
            const lone = client.execute.mock.calls.find((c) => c.arguments[0] === BOOKING_DELETE);
            assert.deepEqual(lone.arguments[1], [passenger.booking_id]);
            assert.equal(lone.arguments[2].serialConsistency, consistencies.serial);
        });

        it("does not count a booking id that never reached bookings (Q13 stopped before its step 3)", async () => {
            const passenger = { user_id: USER, booking_id: Uuid.random() };
            const { client, collection } = loggedFakes([passenger], [], false);

            assert.deepEqual(await createTripSeeder({ client, collection }).reset([first.trip_id]), {
                removed: 1,
                bookings: 0,
                reviews: 0,
                ratings: 0,
            });
        });

        it("still removes the MongoDB document of a trip that is not in Cassandra", async () => {
            const client = fakeClient([]);
            const collection = fakeCollection();

            assert.deepEqual(await createTripSeeder({ client, collection }).reset([first.trip_id]), {
                removed: 0,
                bookings: 0,
                reviews: 0,
                ratings: 0,
            });
            assert.ok(!queries(client).some((q) => q.startsWith("DELETE FROM trips ")));
            assert.equal(collection.deleteOne.mock.callCount(), 1);
        });
    });

    describe("reset with reviews (issue #121)", () => {
        const DRIVER = Uuid.fromString(first.driver_id);
        const PASSENGER_A = Uuid.random();
        const PASSENGER_B = Uuid.random();
        const review = (author, target, minute) => ({
            author_id: author,
            target_id: target,
            review_id: Uuid.random(),
            // In the past: a real reconciliation with a quietMs above 0 would skip a review dated in the future
            created_at: new Date(`2026-11-12T10:0${minute}:00Z`),
        });
        // Two passengers rate the driver, the driver rates one of them
        const REVIEWS = [review(PASSENGER_A, DRIVER, 1), review(PASSENGER_B, DRIVER, 2), review(DRIVER, PASSENGER_A, 3)];

        function fakes(reviews, status = "fixed") {
            const log = [];
            const client = fakeClient([
                [/^SELECT .* FROM trips /, () => result({ rows: [storedRow(first)] })],
                [/^SELECT author_id, target_id, review_id, created_at FROM reviews_by_trip/, () => result({ rows: reviews })],
            ]);
            const execute = client.execute;
            client.execute = mock.fn(async (query, params, options) => {
                log.push(query.split(" WHERE")[0]);
                return execute(query, params, options);
            });
            const ratingReconciler = {
                reconcileUser: mock.fn(async (userId) => {
                    log.push(`RECONCILE ${userId}`);
                    return { userId: userId.toString(), status, reason: "review younger than 60 s", roles: [] };
                }),
            };
            return { client, collection: fakeCollection(), ratingReconciler, log };
        }

        it("removes the reviews and recomputes once the rating of each person rated, then removes the bookings", async () => {
            const { client, collection, ratingReconciler, log } = fakes(REVIEWS);

            assert.deepEqual(await createTripSeeder({ client, collection, ratingReconciler }).reset([first.trip_id]), {
                removed: 1,
                bookings: 0,
                reviews: 3,
                ratings: 2,
            });

            const steps = log.filter((entry) => !entry.startsWith("SELECT"));
            assert.deepEqual(steps.slice(0, 7), [
                ...Array(3).fill("DELETE FROM reviews_by_user"),
                `RECONCILE ${DRIVER}`,
                `RECONCILE ${PASSENGER_A}`,
                ...Array(2).fill("DELETE FROM reviews_by_trip"),
            ]);
            assert.equal(steps[7], "DELETE FROM reviews_by_trip");
            assert.equal(steps[8], "DELETE FROM bookings_by_trip");
            assert.deepEqual(
                ratingReconciler.reconcileUser.mock.calls.map((c) => c.arguments[1]),
                [{ apply: true }, { apply: true }],
            );
        });

        it("reads the reviews in SERIAL and deletes reviews_by_trip by lightweight transaction, with the keys read", async () => {
            const { client, collection, ratingReconciler } = fakes(REVIEWS);
            await createTripSeeder({ client, collection, ratingReconciler }).reset([first.trip_id]);

            const read = client.execute.mock.calls.find((c) => c.arguments[0].includes("FROM reviews_by_trip"));
            assert.equal(read.arguments[2].consistency, consistencies.serial);
            const byUser = client.execute.mock.calls.filter((c) => c.arguments[0].startsWith("DELETE FROM reviews_by_user"));
            assert.deepEqual(byUser[0].arguments[1], [DRIVER, REVIEWS[0].created_at, REVIEWS[0].review_id]);
            const byTrip = client.execute.mock.calls.filter((c) => c.arguments[0].startsWith("DELETE FROM reviews_by_trip"));
            assert.match(byTrip[0].arguments[0], /IF EXISTS$/);
            assert.deepEqual(byTrip[0].arguments[1].slice(1), [PASSENGER_A, DRIVER]);
            assert.equal(byTrip[0].arguments[2].serialConsistency, consistencies.serial);
        });

        it("stops before removing reviews_by_trip when a rating could not be recomputed, so that it can run again", async () => {
            const { client, collection, ratingReconciler, log } = fakes(REVIEWS, "skipped");

            await assert.rejects(
                createTripSeeder({ client, collection, ratingReconciler }).reset([first.trip_id]),
                /not recomputed \(skipped: review younger than 60 s\): run the reset again/,
            );
            assert.ok(!log.includes("DELETE FROM reviews_by_trip"));
            assert.ok(!log.includes("DELETE FROM bookings_by_trip"));
            assert.ok(!log.includes("DELETE FROM trips"));
        });

        it("refuses to remove reviews without the rating reconciliation, before deleting anything", async () => {
            const { client, collection, log } = fakes(REVIEWS);
            await assert.rejects(
                createTripSeeder({ client, collection }).reset([first.trip_id]),
                /has reviews: reset needs the rating reconciliation/,
            );
            assert.ok(log.every((entry) => entry.startsWith("SELECT")));
        });

        it("does not call the reconciliation for a trip without reviews", async () => {
            const { client, collection, ratingReconciler } = fakes([]);
            const result = await createTripSeeder({ client, collection, ratingReconciler }).reset([first.trip_id]);
            assert.equal(result.reviews, 0);
            assert.equal(ratingReconciler.reconcileUser.mock.callCount(), 0);
        });

        it("counts only the reviews still there when it is run again after a stop", async () => {
            const { client, collection, ratingReconciler } = fakes(REVIEWS);
            const execute = client.execute;
            let deletes = 0;
            client.execute = mock.fn(async (query, params, options) => {
                if (query.startsWith("DELETE FROM reviews_by_trip")) {
                    deletes += 1;
                    return result({ applied: deletes !== 2 }); // removed meanwhile by the run that stopped
                }
                return execute(query, params, options);
            });
            const { reviews } = await createTripSeeder({ client, collection, ratingReconciler }).reset([first.trip_id]);
            assert.equal(reviews, 2);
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

        it("leaves out an option that is null in Cassandra (option not given to the API)", () => {
            const row = storedRow(first, { pets: null, luggage: null });

            assert.deepEqual(toSearchDocument(row, "Dominique").options, { smoking: false });
        });

        it("leaves out options when none is set, as the validation allows", () => {
            const row = storedRow(first, { pets: null, smoking: null, luggage: null });

            assert.equal("options" in toSearchDocument(row, "Dominique"), false);
        });
    });
});
