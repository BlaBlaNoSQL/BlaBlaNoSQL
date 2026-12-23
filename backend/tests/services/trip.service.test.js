import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { MAX_TRIP_TRIES } from "../../services/booking.service.js";
import { createTripService, SEARCH_LIMIT } from "../../services/trip.service.js";
import { createTripIndexer } from "../../services/tripIndexer.service.js";

const DRIVER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-12-09T10:00:00Z");

const INPUT = {
    origin: { city: "  Limoges ", lat: 45.83, lon: 1.26 },
    destination: { city: "Saint-Étienne", lat: 45.44, lon: 4.39 },
    departureTime: "2026-12-17T23:30:00Z",
    price: 18.5,
    seatsTotal: 3,
};

const LATER = "2026-12-18T08:00:00.000Z";
const item = (id, price, seatsLeft, departureTime = LATER) => ({ id, price, seatsLeft, departureTime });
const outage = () => new cassandra.errors.NoHostAvailableError({});

/** Trip as findById returns it (Q7). */
const detail = (id, status = "planned") => ({
    id,
    driverId: DRIVER_ID,
    origin: { city: "Limoges", lat: 45.83, lon: 1.26 },
    destination: { city: "Bordeaux", lat: 44.84, lon: -0.58 },
    departureTime: LATER,
    price: 10,
    seatsTotal: 3,
    seatsLeft: 1,
    status,
    options: { pets: null, smoking: true, luggage: null },
    createdAt: NOW.toISOString(),
});

/** Every trip found by the search exists and is planned, unless the test says otherwise. */
function service(trips) {
    return createTripService({ trips: { findById: async (id) => detail(id), ...trips }, now: () => NOW });
}

describe("tripService", () => {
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

        it("completes each result from trips with the fields of the contract, driver as { id }", async () => {
            const findById = mock.fn(async (id) => detail(id));
            const rows = [item("a", 10, 1), item("b", 20, 1)];
            const result = await service({ findByRouteAndDay: async () => rows, findById }).search(QUERY);

            assert.deepEqual(
                findById.mock.calls.map((c) => c.arguments[0]),
                ["a", "b"],
            );
            const { driverId, createdAt, ...expected } = detail("a");
            assert.deepEqual(result[0], { ...expected, driver: { id: driverId } });
            assert.equal(createdAt, NOW.toISOString());
        });

        it("keeps only the trips still planned, and drops one deleted since", async () => {
            const statuses = { a: "planned", b: "cancelled", c: "in_progress" };
            const findById = async (id) => (id === "gone" ? null : detail(id, statuses[id]));
            const rows = ["a", "b", "c", "gone"].map((id) => item(id, 10, 1));
            const result = await service({ findByRouteAndDay: async () => rows, findById }).search(QUERY);
            assert.deepEqual(
                result.map((t) => t.id),
                ["a"],
            );
        });

        it("answers 503 when the detail of a result cannot be read", async (t) => {
            t.mock.method(console, "error", () => {});
            const trips = { findByRouteAndDay: async () => [item("a", 10, 1)], findById: async () => Promise.reject(outage()) };
            await assert.rejects(service(trips).search(QUERY), (err) => err.status === 503);
        });

        it("leaves out the trips that have already left", async () => {
            const rows = [item("gone", 10, 1, "2026-12-09T09:59:00.000Z"), item("now", 10, 1, NOW.toISOString())];
            rows.push(item("later", 10, 1, "2026-12-09T10:01:00.000Z"));
            const result = await service({ findByRouteAndDay: async () => rows }).search(QUERY);
            assert.deepEqual(
                result.map((t) => t.id),
                ["later"],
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

    describe("Q8", () => {
        const TRIP_ID = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
        const timeout = () => new cassandra.errors.OperationTimedOutError("Client timeout");
        const copy = (value) => structuredClone(value);
        const stored = ({ version = 4, ...trip } = {}) => ({
            trip: { ...detail(TRIP_ID), ...trip },
            originKey: "limoges",
            destinationKey: "bordeaux",
            version,
        });

        /**
         * In-memory stand-in for tripModel with the semantics of the transactions of Q8. `before[n]` runs just before
         * the nth transaction (another request passing first); `timeouts[n]` makes it time out, "applied" or "lost".
         */
        function setup({ row = stored(), before = [], timeouts = [], firstName = "Thomas", overrides = {} } = {}) {
            const db = { row };
            const events = [];
            let sends = 0;
            const transaction = (apply) =>
                mock.fn(async (read, next) => {
                    const n = sends++;
                    before[n]?.(db);
                    if (timeouts[n] === "lost") throw timeout();
                    let answer = "gone";
                    if (db.row) {
                        const same = ["version", "originKey", "destinationKey"].every((key) => db.row[key] === read[key]);
                        answer = same && db.row.trip.departureTime === read.trip.departureTime ? "applied" : "refused";
                    }
                    if (answer === "applied") apply(next);
                    if (timeouts[n] === "applied") throw timeout();
                    return answer;
                });
            const trips = {
                findStored: mock.fn(async () => copy(db.row)),
                update: transaction((next) => (db.row = copy(next))),
                remove: transaction(() => (db.row = null)),
                replaceCopies: mock.fn(async () => {}),
                ...overrides.trips,
            };
            const users = { findById: mock.fn(async () => ({ firstName, lastName: "Renard" })), ...overrides.users };
            const reviews = { findRating: mock.fn(async () => ({ sum: 14, count: 3 })), ...overrides.reviews };
            const publish = overrides.publish ?? (async (event) => events.push(event));
            const tripService = createTripService({ trips, users, reviews, events: { publish }, now: () => NOW });
            return { db, events, trips, users, reviews, tripService };
        }

        const change = (fields) => (db) => {
            db.row = { ...db.row, ...fields, trip: { ...db.row.trip, ...fields.trip }, version: (db.row.version ?? 0) + 1 };
        };
        const status = (code, errorCode) => (err) => err.status === code && (!errorCode || err.code === errorCode);
        const silence = (t) => t.mock.method(console, "error", () => {});

        describe("update", () => {
            it("writes the fields sent, then the copies, then publishes the full trip and answers it", async () => {
                const { db, events, trips, tripService } = setup();
                const trip = await tripService.update(TRIP_ID.toUpperCase(), { price: 12, status: "in_progress" });

                assert.deepEqual(trip, { ...detail(TRIP_ID, "in_progress"), price: 12 });
                assert.deepEqual(db.row.trip, trip);
                assert.equal(trips.findStored.mock.calls[0].arguments[0], TRIP_ID);
                const [read, next, fields] = trips.update.mock.calls[0].arguments;
                assert.deepEqual(read, stored());
                assert.equal(next.version, 5);
                assert.deepEqual(fields, ["price", "status"]);
                assert.deepEqual(trips.replaceCopies.mock.calls[0].arguments, [[stored()], next]);
                assert.deepEqual(events, [
                    {
                        type: "trip.updated",
                        id: TRIP_ID,
                        occurredAt: NOW.toISOString(),
                        payload: {
                            version: 5,
                            origin: trip.origin,
                            destination: trip.destination,
                            departureTime: LATER,
                            price: 12,
                            seatsTotal: 3,
                            seatsLeft: 1,
                            status: "in_progress",
                            driver: { id: DRIVER_ID, name: "Thomas", rating: 4.67, ratingCount: 3 },
                            options: trip.options,
                        },
                    },
                ]);
            });

            it("publishes an event the consumer turns into the document of the reindex script", async () => {
                const { events, reviews, tripService } = setup();
                await tripService.update(TRIP_ID, { price: 12 });
                assert.deepEqual(reviews.findRating.mock.calls[0].arguments, [DRIVER_ID, "driver", { quorum: true }]);

                const replaceTrip = mock.fn(async () => true);
                const indexer = createTripIndexer({ events: { ack: async () => {} }, search: { replaceTrip } });
                const summary = await indexer.processEntries([{ id: "1-0", data: JSON.stringify(events[0]) }]);
                assert.equal(summary.applied, 1);
                assert.deepEqual(replaceTrip.mock.calls[0].arguments[0], {
                    _id: TRIP_ID,
                    version: 5,
                    origin: { city: "Limoges", location: { type: "Point", coordinates: [1.26, 45.83] } },
                    destination: { city: "Bordeaux", location: { type: "Point", coordinates: [-0.58, 44.84] } },
                    departureTime: new Date(LATER),
                    price: 12,
                    seatsTotal: 3,
                    seatsLeft: 1,
                    status: "planned",
                    driver: { id: DRIVER_ID, name: "Thomas", rating: 4.67, ratingCount: 3 },
                    options: { smoking: true },
                    updatedAt: NOW,
                });
            });

            it("moves the keys with the city, trimmed, and merges partial options with the stored ones", async () => {
                const { trips, tripService } = setup();
                const destination = { city: " Saint-Étienne ", lat: 45.44, lon: 4.39 };
                const trip = await tripService.update(TRIP_ID, {
                    destination,
                    departureTime: "2026-12-20T08:00:00Z",
                    options: { pets: false },
                });

                assert.equal(trip.destination.city, "Saint-Étienne");
                assert.equal(trip.departureTime, "2026-12-20T08:00:00.000Z");
                assert.deepEqual(trip.options, { pets: false, smoking: true, luggage: null });
                const [reads, after] = trips.replaceCopies.mock.calls[0].arguments;
                assert.equal(reads[0].destinationKey, "bordeaux");
                assert.deepEqual([after.originKey, after.destinationKey], ["limoges", "saint-etienne"]);
            });

            it("refuses one city equal to the stored other one, on destination, without writing", async () => {
                for (const changes of [
                    { origin: { city: "BORDEAUX", lat: 1, lon: 1 } },
                    { destination: { city: "limoges", lat: 1, lon: 1 } },
                ]) {
                    const { trips, tripService } = setup();
                    await assert.rejects(tripService.update(TRIP_ID, changes), (err) => {
                        assert.equal(err.status, 400);
                        assert.equal(err.code, "VALIDATION_ERROR");
                        assert.deepEqual(
                            err.details.map((d) => d.field),
                            ["destination"],
                        );
                        return true;
                    });
                    assert.equal(trips.update.mock.callCount(), 0);
                }
            });

            it("moves seatsLeft by the difference, down to the seats already booked", async () => {
                const more = await setup().tripService.update(TRIP_ID, { seatsTotal: 5 });
                assert.deepEqual([more.seatsTotal, more.seatsLeft], [5, 3]);
                const less = await setup().tripService.update(TRIP_ID, { seatsTotal: 2 });
                assert.deepEqual([less.seatsTotal, less.seatsLeft], [2, 0]);
            });

            it("answers 409 below the seats already booked, without writing nor publishing", async () => {
                const { events, trips, tripService } = setup();
                await assert.rejects(tripService.update(TRIP_ID, { seatsTotal: 1 }), status(409, "CONFLICT"));
                assert.equal(trips.update.mock.callCount(), 0);
                assert.equal(events.length, 0);
            });

            it("leaves the seats alone when the total sent is the stored one", async () => {
                const { trips, tripService } = setup();
                await tripService.update(TRIP_ID, { seatsTotal: 3, price: 5 });
                assert.deepEqual(trips.update.mock.calls[0].arguments[2], ["price"]);
            });

            it("answers 404 TRIP_NOT_FOUND for an unknown trip", async () => {
                const { trips, tripService } = setup({ row: null });
                await assert.rejects(tripService.update(TRIP_ID, { price: 5 }), status(404, "TRIP_NOT_FOUND"));
                assert.equal(trips.update.mock.callCount(), 0);
            });

            it("answers 404 without a new try when the trip is deleted between the read and the write", async () => {
                const { events, trips, tripService } = setup({ before: [(db) => (db.row = null)] });
                await assert.rejects(tripService.update(TRIP_ID, { price: 5 }), status(404, "TRIP_NOT_FOUND"));
                assert.equal(trips.update.mock.callCount(), 1);
                assert.equal(trips.replaceCopies.mock.callCount(), 0);
                assert.equal(events.length, 0);
            });

            it("reads again after a refusal, and computes the seats from the new row", async () => {
                // One more seat booked between the read and the write
                const { events, trips, users, tripService } = setup({ before: [change({ trip: { seatsLeft: 0 } })] });
                const trip = await tripService.update(TRIP_ID, { seatsTotal: 4 });

                assert.deepEqual([trip.seatsTotal, trip.seatsLeft], [4, 1]);
                assert.equal(trips.update.mock.callCount(), 2);
                assert.equal(events[0].payload.version, 6);
                assert.equal(users.findById.mock.callCount(), 1);
            });

            it("answers 409 on the second try when the seats booked meanwhile no longer fit", async () => {
                const { tripService } = setup({ before: [change({ trip: { seatsLeft: 0 } })] });
                await assert.rejects(tripService.update(TRIP_ID, { seatsTotal: 2 }), status(409));
            });

            it("gives every state read to the copies, so that no old key is left", async () => {
                const { trips, tripService } = setup({ before: [change({ originKey: "brive" })] });
                await tripService.update(TRIP_ID, { price: 5 });
                const [reads] = trips.replaceCopies.mock.calls[0].arguments;
                assert.deepEqual(
                    reads.map((read) => read.originKey),
                    ["limoges", "brive"],
                );
            });

            it(`answers 503 after ${MAX_TRIP_TRIES} refusals, without copies nor event`, async () => {
                const { events, trips, tripService } = setup({ before: Array(MAX_TRIP_TRIES).fill(change({})) });
                await assert.rejects(tripService.update(TRIP_ID, { price: 5 }), status(503));
                assert.equal(trips.update.mock.callCount(), MAX_TRIP_TRIES);
                assert.equal(trips.replaceCopies.mock.callCount(), 0);
                assert.equal(events.length, 0);
            });

            it("writes version 1 on a row without version, and passes null as the version read", async () => {
                const { events, trips, tripService } = setup({ row: stored({ version: null }) });
                await tripService.update(TRIP_ID, { price: 5 });
                const [read, next] = trips.update.mock.calls[0].arguments;
                assert.equal(read.version, null);
                assert.equal(next.version, 1);
                assert.equal(events[0].payload.version, 1);
            });

            it("goes on after a timeout when the row shows the change: seats moved once", async () => {
                const { db, events, trips, tripService } = setup({ timeouts: ["applied"] });
                const trip = await tripService.update(TRIP_ID, { seatsTotal: 5, status: "in_progress" });

                assert.deepEqual([trip.seatsTotal, trip.seatsLeft, db.row.version], [5, 3, 5]);
                assert.equal(trips.update.mock.callCount(), 1);
                assert.equal(trips.replaceCopies.mock.callCount(), 1);
                assert.equal(events[0].payload.version, 5);
            });

            it("sends it again after a timeout when the row has not moved, even if it already had the values", async () => {
                const { db, events, trips, tripService } = setup({ timeouts: ["lost", "lost"] });
                const trip = await tripService.update(TRIP_ID, { seatsTotal: 5 });
                assert.deepEqual([trip.seatsLeft, db.row.version], [3, 5]);
                assert.equal(trips.update.mock.callCount(), 3);

                const same = setup({ row: stored({ version: null }), timeouts: ["lost"] });
                await same.tripService.update(TRIP_ID, { price: 10 });
                assert.equal(same.trips.update.mock.callCount(), 2);
                assert.equal(same.events[0].payload.version, 1);
                assert.equal(events.length, 1);
            });

            it("settles a timeout of the last try too", async () => {
                const last = MAX_TRIP_TRIES - 1;
                const timeouts = [...Array(last).fill("lost"), "applied"];
                const trip = await setup({ timeouts }).tripService.update(TRIP_ID, { price: 5 });
                assert.equal(trip.price, 5);
            });

            it("answers 503 and logs the doubt when the read that settles a timeout fails", async (t) => {
                const log = silence(t);
                const reads = [async () => stored(), async () => Promise.reject(outage())];
                const { events, tripService } = setup({
                    timeouts: ["applied"],
                    overrides: { trips: { findStored: async () => reads.shift()() } },
                });
                await assert.rejects(tripService.update(TRIP_ID, { price: 5 }), status(503));
                assert.match(log.mock.calls[0].arguments[0], /in doubt.*limoges > bordeaux/);
                assert.equal(events.length, 0);
            });

            it("still succeeds and publishes when the copies fail: the trip is written, the old keys are logged", async (t) => {
                const log = silence(t);
                const replaceCopies = async () => Promise.reject(timeout());
                const { events, tripService } = setup({ overrides: { trips: { replaceCopies } } });
                assert.equal((await tripService.update(TRIP_ID, { price: 5 })).price, 5);
                assert.match(log.mock.calls[0].arguments[0], /copies not updated.*limoges > bordeaux/);
                assert.equal(events.length, 1);
            });

            it("answers 503 and writes nothing when Cassandra is down before the write", async (t) => {
                silence(t);
                const down = async () => Promise.reject(outage());
                const failures = [
                    { trips: { findStored: down } },
                    { trips: { update: down } },
                    { reviews: { findRating: down } },
                    // A read that times out is not a write in doubt
                    { users: { findById: async () => Promise.reject(timeout()) } },
                ];
                for (const overrides of failures) {
                    const { db, events, tripService } = setup({ overrides });
                    await assert.rejects(tripService.update(TRIP_ID, { price: 5 }), status(503));
                    assert.deepEqual(db.row, stored());
                    assert.equal(events.length, 0);
                }
            });

            it("still succeeds when Redis is down", async (t) => {
                silence(t);
                const publish = async () => Promise.reject(new Error("Redis is not ready"));
                const { tripService } = setup({ overrides: { publish } });
                assert.equal((await tripService.update(TRIP_ID, { price: 5 })).price, 5);
            });

            it("succeeds without event when the driver has no first name, as the reindex script skips the trip", async (t) => {
                const log = silence(t);
                const { events, tripService } = setup({ firstName: null });
                assert.equal((await tripService.update(TRIP_ID, { price: 5 })).price, 5);
                assert.equal(events.length, 0);
                assert.match(log.mock.calls[0].arguments[0], /trip.updated not published/);
            });
        });

        describe("remove", () => {
            it("deletes the trip, then its copies, and publishes trip.deleted with the version read plus 1", async () => {
                const { db, events, trips, tripService } = setup();
                await tripService.remove(TRIP_ID.toUpperCase());

                assert.equal(db.row, null);
                assert.deepEqual(trips.replaceCopies.mock.calls[0].arguments, [[stored()], null]);
                assert.deepEqual(events, [
                    { type: "trip.deleted", id: TRIP_ID, occurredAt: NOW.toISOString(), payload: { version: 5 } },
                ]);
            });

            it("publishes version 1 for a row without version", async () => {
                const { events, tripService } = setup({ row: stored({ version: null }) });
                await tripService.remove(TRIP_ID);
                assert.equal(events[0].payload.version, 1);
            });

            it("answers 404 TRIP_NOT_FOUND for an unknown trip, or one deleted by someone else meanwhile", async () => {
                for (const options of [{ row: null }, { before: [(db) => (db.row = null)] }]) {
                    const { events, tripService } = setup(options);
                    await assert.rejects(tripService.remove(TRIP_ID), status(404, "TRIP_NOT_FOUND"));
                    assert.equal(events.length, 0);
                }
            });

            it("reads again after a refusal and removes the copies at the keys in place", async () => {
                const { events, trips, tripService } = setup({ before: [change({ originKey: "brive" })] });
                await tripService.remove(TRIP_ID);
                const [reads] = trips.replaceCopies.mock.calls[0].arguments;
                assert.equal(reads.at(-1).originKey, "brive");
                assert.equal(events[0].payload.version, 6);
            });

            it(`answers 503 after ${MAX_TRIP_TRIES} refusals, without event`, async () => {
                const { db, events, tripService } = setup({ before: Array(MAX_TRIP_TRIES).fill(change({})) });
                await assert.rejects(tripService.remove(TRIP_ID), status(503));
                assert.notEqual(db.row, null);
                assert.equal(events.length, 0);
            });

            it("never answers 404 for its own deletion after a timeout", async () => {
                const applied = setup({ timeouts: ["applied"] });
                await applied.tripService.remove(TRIP_ID);
                assert.equal(applied.trips.remove.mock.callCount(), 1);
                assert.equal(applied.events[0].payload.version, 5);

                // Not visible to the SERIAL read, committed just before the second try
                const late = setup({ timeouts: ["lost"], before: [undefined, (db) => (db.row = null)] });
                await late.tripService.remove(TRIP_ID);
                assert.equal(late.events.length, 1);
            });

            it("sends it again after a timeout that changed nothing", async () => {
                const { db, trips, tripService } = setup({ timeouts: ["lost"] });
                await tripService.remove(TRIP_ID);
                assert.equal(db.row, null);
                assert.equal(trips.remove.mock.callCount(), 2);
            });

            it("still succeeds and publishes when the copies fail", async (t) => {
                silence(t);
                const replaceCopies = async () => Promise.reject(outage());
                const { events, tripService } = setup({ overrides: { trips: { replaceCopies } } });
                await tripService.remove(TRIP_ID);
                assert.equal(events.length, 1);
            });
        });
    });

    describe("listByDriver", () => {
        it("gives the page of the driver with its pagination", async () => {
            const findByDriver = mock.fn(async () => ({ items: [{ id: "t1" }], nextCursor: "00ab" }));
            const page = await service({ findByDriver }).listByDriver({ driverId: DRIVER_ID, limit: 5, cursor: "00cd" });
            assert.deepEqual(page, { items: [{ id: "t1" }], pagination: { limit: 5, nextCursor: "00ab" } });
            assert.deepEqual(findByDriver.mock.calls[0].arguments, [DRIVER_ID, { limit: 5, cursor: "00cd" }]);
        });

        it("answers 503 when Cassandra is down", async (t) => {
            t.mock.method(console, "error", () => {});
            const findByDriver = async () => Promise.reject(outage());
            await assert.rejects(service({ findByDriver }).listByDriver({ driverId: DRIVER_ID }), (err) => err.status === 503);
        });
    });
});
