import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createTripSearchModel } from "../../models/tripSearch.model.js";
import { createTripIndexer } from "../../services/tripIndexer.service.js";

const TRIP_ID = "6f1c2b9e-8a4d-4c1e-9f3a-2b7d5e8c1a40";
const DRIVER_ID = "0b8e4f6a-3c2d-4e1f-8a7b-9c5d6e2f1a3b";
const BOOKING_ID = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const REVIEW_ID = "1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a";

const tripPayload = (version, overrides = {}) => ({
    version,
    origin: { city: "Limoges", lat: 45.8336, lon: 1.2611 },
    destination: { city: "Bordeaux", lat: 44.8378, lon: -0.5792 },
    departureTime: "2026-12-18T17:30:00.000Z",
    price: 18.5,
    seatsTotal: 3,
    seatsLeft: 3,
    status: "planned",
    driver: { id: DRIVER_ID, name: "Camille", rating: null, ratingCount: 0 },
    options: { pets: false, smoking: false, luggage: "medium" },
    ...overrides,
});

const event = (type, id, payload, occurredAt = "2026-12-09T10:00:00.000Z") => JSON.stringify({ type, id, occurredAt, payload });

const created = (version = 1, overrides) => event("trip.created", TRIP_ID, tripPayload(version, overrides));
const updated = (version, overrides) => event("trip.updated", TRIP_ID, tripPayload(version, overrides));
const booked = (version, seatsLeft) => event("booking.created", BOOKING_ID, { tripId: TRIP_ID, seatsLeft, version });
const deleted = (version) => event("trip.deleted", TRIP_ID, { version });

/** Value at a dotted path ("driver.id"). */
const valueAt = (doc, path) => path.split(".").reduce((value, key) => value?.[key], doc);

/** The few filter shapes tripSearch.model.js sends: equality, $lt, $ne and $not: { $gt }. */
function matches(doc, filter) {
    return Object.entries(filter).every(([path, condition]) => {
        const value = valueAt(doc, path);
        if (condition?.$lt !== undefined) return value < condition.$lt;
        if (condition?.$ne !== undefined) return value !== condition.$ne;
        if (condition?.$not?.$gt !== undefined) return !(value > condition.$not.$gt);
        return value === condition;
    });
}

function setDotted(doc, changes) {
    for (const [path, value] of Object.entries(changes)) {
        const keys = path.split(".");
        const last = keys.pop();
        keys.reduce((target, key) => target[key], doc)[last] = value;
    }
}

/** The few aggregation expressions of replaceTrip: field path, $literal, $mergeObjects, $cond, $and, $eq, $gt. */
function evaluate(expression, doc) {
    if (typeof expression === "string" && expression.startsWith("$")) return valueAt(doc, expression.slice(1));
    if (expression === null || typeof expression !== "object" || expression instanceof Date) return expression;
    if ("$literal" in expression) return structuredClone(expression.$literal);
    if ("$mergeObjects" in expression) return Object.assign({}, ...expression.$mergeObjects.map((e) => evaluate(e, doc)));
    if ("$cond" in expression) {
        const { if: test, then, else: otherwise } = expression.$cond;
        return evaluate(test, doc) ? evaluate(then, doc) : evaluate(otherwise, doc);
    }
    if ("$and" in expression) return expression.$and.every((e) => evaluate(e, doc));
    if ("$eq" in expression) {
        const [left, right] = expression.$eq.map((e) => evaluate(e, doc));
        return left === right;
    }
    if ("$gt" in expression) {
        const [left, right] = expression.$gt.map((e) => evaluate(e, doc));
        return left > right;
    }
    return Object.fromEntries(Object.entries(expression).map(([key, value]) => [key, evaluate(value, doc)]));
}

/** A $set, or an update pipeline made of one $replaceWith. */
function applyUpdate(doc, update) {
    if (Array.isArray(update)) return evaluate(update[0].$replaceWith, doc);
    const next = structuredClone(doc);
    setDotted(next, update.$set);
    return next;
}

/**
 * In-memory trips_search: unique _id, upsert and the validation refusal (seatsLeft above seatsTotal, code 121), enough
 * to run the real tripSearch.model.js.
 */
function fakeCollection() {
    const docs = new Map();
    const fail = (code) => Object.assign(new Error(`E${code}`), { code });
    const write = (doc) => {
        if (doc.seatsLeft > doc.seatsTotal) throw fail(121);
        docs.set(doc._id, doc);
    };
    return {
        docs,
        async updateOne(filter, update, { upsert } = {}) {
            const current = docs.get(filter._id);
            if (current && matches(current, filter)) {
                write(applyUpdate(current, update));
                return { matchedCount: 1 };
            }
            if (!upsert) return { matchedCount: 0 };
            if (current) throw fail(11000);
            write(applyUpdate({ _id: filter._id }, update));
            return { matchedCount: 0, upsertedCount: 1 };
        },
        async updateMany(filter, { $set }) {
            let modifiedCount = 0;
            for (const doc of docs.values()) {
                if (matches(doc, filter)) {
                    setDotted(doc, $set);
                    modifiedCount += 1;
                }
            }
            return { modifiedCount };
        },
    };
}

/** The database around trips_search, created by database/mongodb/trips-search.js (validation knowing version). */
function fakeDb(
    collection,
    collections = [{ name: "trips_search", options: { validator: { $jsonSchema: { properties: { version: {} } } } } }],
) {
    return { collection: () => collection, listCollections: () => ({ toArray: async () => collections }) };
}

/** In-memory events:trips with the pending list of one consumer, as the model returns its entries. */
function fakeStream(datas = []) {
    let next = 1;
    const entries = [];
    const pending = [];
    const add = (data) => entries.push({ id: `${next++}-0`, data });
    datas.forEach(add);
    return {
        add,
        pending,
        ensureGroup: mock.fn(async () => true),
        countPending: mock.fn(async () => pending.length),
        readPending: mock.fn(async (count) => pending.slice(0, count)),
        readNew: mock.fn(async (count) => {
            const batch = entries.splice(0, count);
            pending.push(...batch);
            return batch;
        }),
        ack: mock.fn(async (ids) => {
            for (const id of ids)
                pending.splice(
                    pending.findIndex((entry) => entry.id === id),
                    1,
                );
            return ids.length;
        }),
    };
}

function setup(datas, { search } = {}) {
    const collection = fakeCollection();
    const events = fakeStream(datas);
    const logger = { info: mock.fn(), error: mock.fn() };
    const indexer = createTripIndexer({
        events,
        search: search ?? createTripSearchModel(() => fakeDb(collection)),
        retryMs: 0,
        logger,
    });
    /** One read of new entries, processed: what one turn of run does. */
    const step = async () => indexer.processEntries(await events.readNew(100, 0));
    return { collection, events, indexer, logger, step, copy: () => collection.docs.get(TRIP_ID) };
}

describe("tripIndexer", () => {
    describe("applying events", () => {
        it("writes the copy of a new trip: GeoJSON points, dates, updatedAt from occurredAt", async () => {
            const { copy, step } = setup([created(1)]);

            assert.deepEqual(await step(), { applied: 1, ignored: 0, rejected: 0 });

            assert.deepEqual(copy(), {
                _id: TRIP_ID,
                version: 1,
                origin: { city: "Limoges", location: { type: "Point", coordinates: [1.2611, 45.8336] } },
                destination: { city: "Bordeaux", location: { type: "Point", coordinates: [-0.5792, 44.8378] } },
                departureTime: new Date("2026-12-18T17:30:00.000Z"),
                price: 18.5,
                seatsTotal: 3,
                seatsLeft: 3,
                status: "planned",
                driver: { id: DRIVER_ID, name: "Camille", rating: null, ratingCount: 0 },
                options: { pets: false, smoking: false, luggage: "medium" },
                updatedAt: new Date("2026-12-09T10:00:00.000Z"),
            });
        });

        it("copies only the fields of the copy, and only the options given", async () => {
            const { copy, step } = setup([
                created(1, {
                    extra: "x",
                    $where: "1",
                    options: { pets: true, unknown: 1 },
                    driver: { id: DRIVER_ID, name: "C" },
                }),
            ]);

            await step();

            assert.equal("extra" in copy(), false);
            assert.equal("$where" in copy(), false);
            assert.deepEqual(copy().options, { pets: true });
            assert.deepEqual(copy().driver, { id: DRIVER_ID, name: "C", rating: null, ratingCount: 0 });
        });

        it("leaves out null options, and options altogether when none is given", async () => {
            const { copy, step } = setup([created(1, { options: { pets: true, smoking: null, luggage: null } })]);
            await step();
            assert.deepEqual(copy().options, { pets: true });

            for (const options of [null, { pets: null, smoking: null, luggage: null }]) {
                const other = setup([created(1, { options })]);
                await other.step();
                assert.equal("options" in other.copy(), false);
            }
        });

        it("applies a booking to the seats left, with the version of the trip", async () => {
            const { copy, step } = setup([created(1), booked(2, 1)]);

            await step();

            assert.equal(copy().seatsLeft, 1);
            assert.equal(copy().version, 2);
        });

        it("acknowledges every entry of the batch", async () => {
            const { events, step } = setup([created(1), booked(2, 1)]);

            await step();

            assert.deepEqual(events.ack.mock.calls[0].arguments[0], ["1-0", "2-0"]);
            assert.equal(events.pending.length, 0);
        });

        it("updates the rating of the driver in all their trips, never with fewer reviews", async () => {
            const review = (rating, ratingCount) =>
                event("review.created", REVIEW_ID, { targetUserId: DRIVER_ID, rating, ratingCount });
            const { copy, step } = setup([created(1), review(4.5, 2), review(4, 1)]);

            assert.deepEqual(await step(), { applied: 2, ignored: 1, rejected: 0 });

            assert.deepEqual(copy().driver, { id: DRIVER_ID, name: "Camille", rating: 4.5, ratingCount: 2 });
        });
    });

    describe("replay and order", () => {
        it("replaying the same events creates no duplicate and changes nothing", async () => {
            const datas = [created(1), booked(2, 2), updated(3, { price: 20, seatsLeft: 2 })];
            const { collection, events, step } = setup(datas);
            await step();
            const before = structuredClone(collection.docs.get(TRIP_ID));

            datas.forEach(events.add);

            // created (v1) and the booking (v2) are older than the copy (v3); the update (v3) writes the same state again
            assert.deepEqual(await step(), { applied: 1, ignored: 2, rejected: 0 });
            assert.equal(collection.docs.size, 1);
            assert.deepEqual(collection.docs.get(TRIP_ID), before);
        });

        it("ignores an event older than the copy (late, out of order)", async () => {
            const { copy, step } = setup([created(1), updated(3, { price: 25 }), booked(2, 1)]);

            assert.deepEqual(await step(), { applied: 2, ignored: 1, rejected: 0 });

            assert.equal(copy().price, 25);
            assert.equal(copy().seatsLeft, 3);
            assert.equal(copy().version, 3);
        });

        it("applies an event of the same version: two events may describe the same state v", async () => {
            const cancelled = event("booking.cancelled", BOOKING_ID, { tripId: TRIP_ID, seatsLeft: 3, version: 5 });
            const { copy, step } = setup([created(1), cancelled, updated(5, { price: 22 })]);

            assert.deepEqual(await step(), { applied: 3, ignored: 0, rejected: 0 });

            assert.equal(copy().price, 22);
            assert.equal(copy().version, 5);
        });

        it("reads a copy without version (written before the field) as version 0", async () => {
            const { collection, copy, step } = setup([booked(1, 2)]);
            const { version, ...withoutVersion } = JSON.parse(created(1)).payload;
            assert.equal(version, 1);
            collection.docs.set(TRIP_ID, { _id: TRIP_ID, ...withoutVersion });

            await step();

            assert.equal(copy().seatsLeft, 2);
            assert.equal(copy().version, 1);
        });

        it("keeps a deleted trip deleted when an older update arrives afterwards", async () => {
            const { copy, step } = setup([created(1), deleted(3), updated(2, { price: 30 })]);

            assert.deepEqual(await step(), { applied: 2, ignored: 1, rejected: 0 });

            assert.equal(copy().status, "deleted");
            assert.equal(copy().version, 3);
            assert.equal(copy().price, 18.5);
        });

        it("never brings a deleted trip back, even with an update of the same version", async () => {
            const { copy, step } = setup([created(1), updated(2), deleted(2), updated(2, { price: 30 }), booked(2, 1)]);

            assert.deepEqual(await step(), { applied: 3, ignored: 2, rejected: 0 });

            assert.equal(copy().status, "deleted");
            assert.equal(copy().price, 18.5);
            assert.equal(copy().seatsLeft, 3);
        });

        it("keeps the driver rating of the copy when an update carries an older one, the name of the update", async () => {
            const review = event("review.created", REVIEW_ID, { targetUserId: DRIVER_ID, rating: 4.5, ratingCount: 2 });
            const driver = { id: DRIVER_ID, name: "Camille D.", rating: 4, ratingCount: 1 };
            const { copy, step } = setup([created(1), review, updated(2, { price: 25, driver })]);

            await step();

            assert.equal(copy().price, 25);
            assert.deepEqual(copy().driver, { id: DRIVER_ID, name: "Camille D.", rating: 4.5, ratingCount: 2 });
        });

        it("takes a newer driver rating from an update", async () => {
            const driver = { id: DRIVER_ID, name: "Camille", rating: 3.5, ratingCount: 4 };
            const { copy, step } = setup([created(1), updated(2, { driver })]);

            await step();

            assert.deepEqual(copy().driver, driver);
        });

        it("writes ids in lowercase: the same trip in capitals makes no second copy", async () => {
            const upper = TRIP_ID.toUpperCase();
            const { collection, copy, step } = setup([
                event("trip.created", upper, tripPayload(1, { driver: { id: DRIVER_ID.toUpperCase(), name: "Camille" } })),
                event("booking.created", BOOKING_ID, { tripId: upper, seatsLeft: 2, version: 2 }),
                event("review.created", REVIEW_ID, { targetUserId: DRIVER_ID.toUpperCase(), rating: 5, ratingCount: 1 }),
            ]);

            assert.deepEqual(await step(), { applied: 3, ignored: 0, rejected: 0 });

            assert.deepEqual([...collection.docs.keys()], [TRIP_ID]);
            assert.equal(copy().seatsLeft, 2);
            assert.deepEqual(copy().driver, { id: DRIVER_ID, name: "Camille", rating: 5, ratingCount: 1 });
        });

        it("ignores a booking or a deletion for a trip missing from the copy", async () => {
            const { collection, step } = setup([booked(2, 1), deleted(3)]);

            assert.deepEqual(await step(), { applied: 0, ignored: 2, rejected: 0 });
            assert.equal(collection.docs.size, 0);
        });
    });

    describe("entries that can never be applied", () => {
        for (const [label, data, reason] of [
            ["data that is not JSON", "{oops", /not JSON/],
            ["an entry trimmed from the stream", null, /trimmed/],
            ["JSON that is not an object", "[1]", /Unknown event type/],
            ["a type outside the contract", event("trip.archived", TRIP_ID, {}), /Unknown event type/],
            ["a trip without its fields", event("trip.created", TRIP_ID, { version: 1 }), /lacks/],
            ["an id that is not a uuid", event("trip.deleted", "42", { version: 1 }), /uuid/],
            ["a version of 0", deleted(0), /version must be an integer/],
            [
                "a booking whose tripId is not a uuid",
                event("booking.created", BOOKING_ID, { tripId: "x", seatsLeft: 1, version: 2 }),
                /tripId/,
            ],
            ["a negative seatsLeft", booked(2, -1), /seatsLeft/],
            [
                "a rating above 5",
                event("review.created", REVIEW_ID, { targetUserId: DRIVER_ID, rating: 6, ratingCount: 1 }),
                /rating/,
            ],
            ["a driver that is not an object", created(1, { driver: "Camille" }), /driver must be an object/],
            ["a place that is not an object", created(1, { origin: "Limoges" }), /origin must be an object/],
            ["an invalid departureTime", created(1, { departureTime: "tomorrow" }), /departureTime/],
            ["a document refused by the validation", created(1, { seatsLeft: 4 }), /E121/],
        ]) {
            it(`skips ${label}: logged, acknowledged, and the next entries still applied`, async () => {
                const { events, logger, step } = setup([data, created(1)]);

                assert.deepEqual(await step(), { applied: 1, ignored: 0, rejected: 1 });

                assert.match(logger.error.mock.calls[0].arguments[0], /entry 1-0 skipped/);
                assert.match(logger.error.mock.calls[0].arguments[0], reason);
                assert.equal(events.pending.length, 0);
            });
        }
    });

    describe("failures and restarts", () => {
        function failingOnce() {
            const collection = fakeCollection();
            const model = createTripSearchModel(() => fakeDb(collection));
            let failures = 1;
            const search = {
                ...model,
                updateSeats: mock.fn(async (...args) => {
                    if (failures-- > 0) throw new Error("MongoDB down");
                    return model.updateSeats(...args);
                }),
            };
            return { collection, search };
        }

        it("leaves unacknowledged the entry that failed and those after it", async () => {
            const { search } = failingOnce();
            const { events, indexer } = setup([created(1), booked(2, 1), booked(3, 0)], { search });

            await assert.rejects(indexer.processEntries(await events.readNew(100, 0)), /MongoDB down/);

            assert.deepEqual(events.ack.mock.calls[0].arguments[0], ["1-0"]);
            assert.deepEqual(
                events.pending.map((entry) => entry.id),
                ["2-0", "3-0"],
            );
        });

        it("throws the failure of the entry, not the one of the acknowledgement, and logs the latter", async () => {
            const { search } = failingOnce();
            const { events, indexer, logger } = setup([created(1), booked(2, 1)], { search });
            events.ack = mock.fn(async () => {
                throw new Error("Redis down");
            });

            await assert.rejects(indexer.processEntries(await events.readNew(100, 0)), /MongoDB down/);

            assert.match(logger.error.mock.calls[0].arguments[0], /acknowledgement of 1 entr\(ies\) failed: Redis down/);
        });

        it("throws the failure of the acknowledgement when every entry was applied", async () => {
            const { events, indexer } = setup([created(1)]);
            events.ack = mock.fn(async () => {
                throw new Error("Redis down");
            });

            await assert.rejects(indexer.processEntries(await events.readNew(100, 0)), /Redis down/);
        });

        it("processes the pending entries (XREADGROUP … 0) until none is left", async () => {
            const { events, indexer, copy } = setup([created(1), booked(2, 1), booked(3, 0)]);
            await events.readNew(100, 0);

            await indexer.processPending();

            assert.equal(copy().seatsLeft, 0);
            assert.equal(events.pending.length, 0);
        });

        it("run: pending entries first, then new ones; after a failure, the entry is processed again", async () => {
            const { collection, search } = failingOnce();
            const { events, indexer, logger } = setup([created(1)], { search });
            await events.readNew(100, 0); // delivered before a crash, never acknowledged
            events.add(booked(2, 1));
            events.add(booked(3, 0));
            const stop = new AbortController();
            const readNew = events.readNew;
            events.readNew = mock.fn(async (...args) => {
                const batch = await readNew(...args);
                if (batch.length === 0) stop.abort();
                return batch;
            });

            await indexer.run({ signal: stop.signal });

            assert.equal(collection.docs.get(TRIP_ID).seatsLeft, 0);
            assert.equal(collection.docs.get(TRIP_ID).version, 3);
            assert.equal(events.pending.length, 0);
            assert.equal(events.countPending.mock.callCount(), 1);
            assert.match(logger.error.mock.calls[0].arguments[0], /MongoDB down; pending entries read again/);
            assert.match(logger.info.mock.calls[0].arguments[0], /group trip-indexer created/);
        });

        for (const [label, collections, message] of [
            ["missing", [], /collection trips_search missing: run database\/mongodb\/trips-search.js first/],
            [
                "without version in its validation",
                [{ name: "trips_search", options: { validator: { $jsonSchema: { properties: { price: {} } } } } }],
                /validation of trips_search does not know version: run database\/mongodb\/trips-search.js again/,
            ],
            ["without validation", [{ name: "trips_search", options: {} }], /does not know version/],
        ]) {
            it(`run: refuses to start, before reading the stream, when trips_search is ${label}`, async () => {
                const collection = fakeCollection();
                const search = createTripSearchModel(() => fakeDb(collection, collections));
                const { events, indexer } = setup([created(1)], { search });

                await assert.rejects(indexer.run({ signal: new AbortController().signal }), message);

                assert.equal(events.ensureGroup.mock.callCount(), 0);
                assert.equal(events.readNew.mock.callCount(), 0);
            });
        }

        it("run: stops at once when the signal is already aborted, after creating the group", async () => {
            const { events, indexer } = setup([created(1)]);
            const stop = new AbortController();
            stop.abort();

            await indexer.run({ signal: stop.signal });

            assert.equal(events.ensureGroup.mock.callCount(), 1);
            assert.equal(events.readNew.mock.callCount(), 0);
        });
    });
});
