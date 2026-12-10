import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { buildDemoTrips } from "../lib/demoTrips.js";
import { average, createMongoReindexer, PAGE_SIZE } from "../lib/mongoReindexer.js";
import { toSearchDocument } from "../lib/searchDocument.js";

const { BigDecimal, consistencies, Long, Uuid } = cassandra.types;

const [first, second, third] = buildDemoTrips(new Date("2026-12-09T13:30:00Z"));

/** A trips row as the driver returns it. */
const storedRow = (trip) => ({
    ...trip,
    trip_id: Uuid.fromString(trip.trip_id),
    driver_id: Uuid.fromString(trip.driver_id),
    price: BigDecimal.fromString(trip.price),
});

/**
 * Fake Cassandra client: the trips table answers page after page, users answers the first name of `names`,
 * user_rating the counters of `ratings` (as Long, like the driver).
 * @param {object[][]} pages Rows of each page
 * @param {Record<string, string | null>} names First name per driver id; absent means no users row
 * @param {Record<string, { sum: number, count: number }>} ratings Driver counters per driver id; absent means no row
 */
function fakeClient(pages, names = {}, ratings = {}) {
    return {
        execute: mock.fn(async (query, params, options) => {
            if (query.startsWith("SELECT first_name")) {
                const id = params[0].toString();
                const rows = id in names ? [{ first_name: names[id] }] : [];
                return { rows, first: () => rows[0] ?? null };
            }
            if (query.includes("FROM user_rating")) {
                const id = params[0].toString();
                const rating = ratings[id];
                const rows = rating
                    ? [{ rating_sum: Long.fromNumber(rating.sum), rating_count: Long.fromNumber(rating.count) }]
                    : [];
                return { rows, first: () => rows[0] ?? null };
            }
            const index = options.pageState ?? 0;
            return { rows: pages[index] ?? [], pageState: index + 1 < pages.length ? index + 1 : undefined };
        }),
    };
}

function fakeCollection({ bulkWrite = async () => {} } = {}) {
    return { deleteMany: mock.fn(async () => ({ deletedCount: 7 })), bulkWrite: mock.fn(bulkWrite) };
}

const STARTED_AT = new Date("2026-12-09T17:00:00Z");
/** Reindexer whose run starts at STARTED_AT. */
const reindexer = (client, collection) => createMongoReindexer({ client, collection, now: () => STARTED_AT });
/** Removal of the documents not written, among those unchanged since the start. */
const removal = (ids) => [{ _id: { $nin: ids }, updatedAt: { $lt: STARTED_AT } }];

const allNames = Object.fromEntries([first, second, third].map((t) => [t.driver_id, "Dominique"]));
const tripQueries = (client) => client.execute.mock.calls.filter((c) => c.arguments[0].includes("FROM trips"));
const writtenDocuments = (collection) =>
    collection.bulkWrite.mock.calls.flatMap((c) =>
        c.arguments[0].map((op) => op.updateOne.update[0].$replaceWith.$mergeObjects[0].$literal),
    );

/** Error the MongoDB driver throws when some operations of an unordered bulkWrite are refused. */
function bulkWriteError(writeErrors) {
    return Object.assign(new Error("bulk write failed"), { name: "MongoBulkWriteError", writeErrors });
}

describe("mongoReindexer", () => {
    it("writes every trip first, then removes only the documents of the trips not written", async () => {
        const client = fakeClient([[storedRow(first)], [storedRow(second)]], allNames);
        let writesBeforeRemoval = 0;
        const collection = fakeCollection();
        collection.deleteMany.mock.mockImplementation(async () => {
            writesBeforeRemoval = collection.bulkWrite.mock.callCount();
            return { deletedCount: 7 };
        });

        const summary = await reindexer(client, collection).reindex();

        assert.deepEqual(summary, { read: 2, written: 2, kept: 0, removed: 7, rejected: [] });
        assert.equal(writesBeforeRemoval, 2);
        assert.deepEqual(collection.deleteMany.mock.calls[0].arguments, removal([first.trip_id, second.trip_id]));
    });

    it("writes the document of the demo trips with its version, by upsert unless the copy is newer or deleted", async () => {
        const client = fakeClient([[{ ...storedRow(first), version: 4 }]], allNames);
        const collection = fakeCollection();

        await reindexer(client, collection).reindex();

        const doc = { ...toSearchDocument(storedRow(first), "Dominique"), version: 4 };
        const [operations, options] = collection.bulkWrite.mock.calls[0].arguments;
        const newerRating = {
            $and: [{ $eq: ["$driver.id", { $literal: doc.driver.id }] }, { $gt: ["$driver.ratingCount", { $literal: 0 }] }],
        };
        assert.deepEqual(operations, [
            {
                updateOne: {
                    filter: { _id: first.trip_id, version: { $not: { $gt: 4 } }, status: { $ne: "deleted" } },
                    update: [
                        {
                            $replaceWith: {
                                $mergeObjects: [
                                    { $literal: doc },
                                    {
                                        driver: {
                                            $mergeObjects: [
                                                { $literal: doc.driver },
                                                {
                                                    $cond: {
                                                        if: newerRating,
                                                        then: { rating: "$driver.rating", ratingCount: "$driver.ratingCount" },
                                                        else: {},
                                                    },
                                                },
                                            ],
                                        },
                                    },
                                ],
                            },
                        },
                    ],
                    upsert: true,
                },
            },
        ]);
        assert.deepEqual(options, { ordered: false });
    });

    it("leaves version out for a trip that has none in Cassandra, and compares it as 0", async () => {
        const client = fakeClient([[{ ...storedRow(first), version: null }]], allNames);
        const collection = fakeCollection();

        await reindexer(client, collection).reindex();

        assert.equal("version" in writtenDocuments(collection)[0], false);
        const [operation] = collection.bulkWrite.mock.calls[0].arguments[0];
        assert.deepEqual(operation.updateOne.filter.version, { $not: { $gt: 0 } });
    });

    it("keeps a copy still refused on a second try (newer or deleted), and never removes it", async () => {
        const client = fakeClient([[storedRow(first), storedRow(second), storedRow(third)]], allNames);
        const answers = [
            [
                { index: 0, code: 11000, errmsg: "E11000 duplicate key error" },
                { index: 2, code: 121, errmsg: "Document failed validation" },
            ],
            [{ index: 0, code: 11000, errmsg: "E11000 duplicate key error" }],
        ];
        const collection = fakeCollection({
            bulkWrite: async () => {
                throw bulkWriteError(answers.shift());
            },
        });

        const summary = await reindexer(client, collection).reindex();

        assert.equal(collection.bulkWrite.mock.callCount(), 2);
        // the second try sends only the trip refused for a duplicate key
        assert.deepEqual(
            writtenDocuments(collection).map((doc) => doc._id),
            [first.trip_id, second.trip_id, third.trip_id, first.trip_id],
        );
        assert.deepEqual([summary.written, summary.kept], [1, 1]);
        assert.deepEqual(
            summary.rejected.map((r) => r.tripId),
            [third.trip_id],
        );
        assert.deepEqual(collection.deleteMany.mock.calls[0].arguments, removal([second.trip_id, first.trip_id]));
    });

    it("counts as written a trip whose duplicate key came from the consumer inserting it at the same time", async () => {
        const client = fakeClient([[storedRow(first), storedRow(second)]], allNames);
        let call = 0;
        const collection = fakeCollection({
            bulkWrite: async () => {
                call += 1;
                if (call === 1) throw bulkWriteError([{ index: 1, code: 11000, errmsg: "E11000 duplicate key error" }]);
            },
        });

        const summary = await reindexer(client, collection).reindex();

        assert.equal(collection.bulkWrite.mock.callCount(), 2);
        assert.deepEqual([summary.written, summary.kept, summary.rejected.length], [2, 0, 0]);
        assert.deepEqual(collection.deleteMany.mock.calls[0].arguments, removal([first.trip_id, second.trip_id]));
    });

    it("reports a trip refused on the second try for another reason", async () => {
        const client = fakeClient([[storedRow(first)]], allNames);
        const answers = [
            [{ index: 0, code: 11000, errmsg: "E11000 duplicate key error" }],
            [{ index: 0, code: 121, errmsg: "Document failed validation" }],
        ];
        const collection = fakeCollection({
            bulkWrite: async () => {
                throw bulkWriteError(answers.shift());
            },
        });

        const summary = await reindexer(client, collection).reindex();

        assert.deepEqual([summary.written, summary.kept], [0, 0]);
        assert.deepEqual(summary.rejected, [
            { tripId: first.trip_id, reason: "MongoDB error 121: Document failed validation" },
        ]);
    });

    it("reads the whole trips table page by page, in LOCAL_QUORUM, with prepared statements", async () => {
        const client = fakeClient([[storedRow(first)], [storedRow(second)], [storedRow(third)]], allNames);
        const collection = fakeCollection();

        const summary = await reindexer(client, collection).reindex();

        assert.equal(summary.read, 3);
        assert.equal(collection.bulkWrite.mock.callCount(), 3);
        const calls = tripQueries(client);
        assert.equal(calls.length, 3);
        const [query, params, options] = calls[0].arguments;
        assert.match(query, /^SELECT trip_id, driver_id, .* FROM trips$/);
        assert.doesNotMatch(query, /ALLOW FILTERING/);
        assert.deepEqual(params, []);
        assert.deepEqual(options, {
            prepare: true,
            consistency: consistencies.localQuorum,
            fetchSize: PAGE_SIZE,
            pageState: undefined,
        });
        assert.equal(calls[1].arguments[2].pageState, 1);
        assert.equal(calls[2].arguments[2].pageState, 2);
    });

    it("reads each driver's first name once", async () => {
        const sameDriver = { ...second, driver_id: first.driver_id };
        const client = fakeClient([[storedRow(first), storedRow(sameDriver)]], allNames);

        await reindexer(client, fakeCollection()).reindex();

        const driverReads = client.execute.mock.calls.filter((c) => c.arguments[0].startsWith("SELECT first_name"));
        assert.equal(driverReads.length, 1);
        assert.deepEqual(driverReads[0].arguments[2], { prepare: true, consistency: consistencies.localQuorum });
    });

    it("copies the driver rating of user_rating (role driver), read once per driver", async () => {
        const sameDriver = { ...second, driver_id: first.driver_id };
        const ratings = { [first.driver_id]: { sum: 14, count: 3 } };
        const client = fakeClient([[storedRow(first), storedRow(sameDriver)]], allNames, ratings);
        const collection = fakeCollection();

        await reindexer(client, collection).reindex();

        assert.deepEqual(
            writtenDocuments(collection).map((doc) => doc.driver),
            [
                { id: first.driver_id, name: "Dominique", rating: 4.67, ratingCount: 3 },
                { id: first.driver_id, name: "Dominique", rating: 4.67, ratingCount: 3 },
            ],
        );
        const ratingReads = client.execute.mock.calls.filter((c) => c.arguments[0].includes("FROM user_rating"));
        assert.equal(ratingReads.length, 1);
        const [query, params, options] = ratingReads[0].arguments;
        assert.match(query, /WHERE user_id = \? AND role = \?$/);
        assert.equal(params[0].toString(), first.driver_id);
        assert.equal(params[1], "driver");
        assert.deepEqual(options, { prepare: true, consistency: consistencies.localQuorum });
    });

    it("writes rating null and ratingCount 0 for a driver without a user_rating row", async () => {
        const client = fakeClient([[storedRow(first)]], allNames);
        const collection = fakeCollection();

        await reindexer(client, collection).reindex();

        const [doc] = writtenDocuments(collection);
        assert.equal(doc.driver.rating, null);
        assert.equal(doc.driver.ratingCount, 0);
    });

    it("compares the copy rating with the count read in Cassandra, to keep a newer review.created", async () => {
        const ratings = { [first.driver_id]: { sum: 9, count: 2 } };
        const client = fakeClient([[storedRow(first)]], allNames, ratings);
        const collection = fakeCollection();

        await reindexer(client, collection).reindex();

        const [operation] = collection.bulkWrite.mock.calls[0].arguments[0];
        const driver = operation.updateOne.update[0].$replaceWith.$mergeObjects[1].driver.$mergeObjects;
        assert.deepEqual(driver[0], { $literal: { id: first.driver_id, name: "Dominique", rating: 4.5, ratingCount: 2 } });
        assert.deepEqual(driver[1].$cond.if.$and[1], { $gt: ["$driver.ratingCount", { $literal: 2 }] });
    });

    it("does not read the rating of a driver without a first name", async () => {
        const client = fakeClient([[storedRow(first)]], {});

        await reindexer(client, fakeCollection()).reindex();

        const ratingReads = client.execute.mock.calls.filter((c) => c.arguments[0].includes("FROM user_rating"));
        assert.equal(ratingReads.length, 0);
    });

    it("averages like review.created: 2 decimals, null without a review", () => {
        assert.equal(average(0, 0), null);
        assert.equal(average(5, 1), 5);
        assert.equal(average(17, 5), 3.4);
        assert.equal(average(14, 3), 4.67);
    });

    it("empties the collection when Cassandra holds no trip", async () => {
        const client = fakeClient([[]]);
        const collection = fakeCollection();

        assert.deepEqual(await reindexer(client, collection).reindex(), {
            read: 0,
            written: 0,
            kept: 0,
            removed: 7,
            rejected: [],
        });
        assert.equal(collection.bulkWrite.mock.callCount(), 0);
        assert.deepEqual(collection.deleteMany.mock.calls[0].arguments, removal([]));
    });

    it("writes a trip created without options, which Cassandra stores as null", async () => {
        const bare = { ...storedRow(first), pets: null, smoking: null, luggage: null };
        const client = fakeClient([[bare]], allNames);
        const collection = fakeCollection();

        const summary = await reindexer(client, collection).reindex();

        assert.equal(summary.written, 1);
        assert.equal("options" in writtenDocuments(collection)[0], false);
    });

    it("reports a trip whose driver has no first name, and still writes the others", async () => {
        const named = { ...first, driver_id: "00000000-0000-4000-8000-000000000001" };
        const empty = { ...second, driver_id: "00000000-0000-4000-8000-000000000002" };
        const unknown = { ...third, driver_id: "00000000-0000-4000-8000-000000000003" };
        const names = { [named.driver_id]: "Dominique", [empty.driver_id]: null };
        const client = fakeClient([[storedRow(named), storedRow(empty), storedRow(unknown)]], names);
        const collection = fakeCollection();

        const summary = await reindexer(client, collection).reindex();

        assert.equal(summary.written, 1);
        assert.deepEqual(
            summary.rejected.map((r) => r.tripId),
            [empty.trip_id, unknown.trip_id],
        );
        // As if the collection had been emptied: the old copies of the refused trips go too
        assert.deepEqual(collection.deleteMany.mock.calls[0].arguments, removal([named.trip_id]));
        assert.match(summary.rejected[0].reason, /has no first name in users/);
        assert.deepEqual(
            writtenDocuments(collection).map((doc) => doc._id),
            [named.trip_id],
        );
    });

    it("reports the documents refused by the validation, and counts the others as written", async () => {
        const client = fakeClient([[storedRow(first), storedRow(second), storedRow(third)]], allNames);
        const collection = fakeCollection({
            bulkWrite: async () => {
                throw bulkWriteError([{ index: 1, code: 121, errmsg: "Document failed validation" }]);
            },
        });

        const summary = await reindexer(client, collection).reindex();

        assert.equal(summary.written, 2);
        assert.deepEqual(summary.rejected, [
            { tripId: second.trip_id, reason: "MongoDB error 121: Document failed validation" },
        ]);
        assert.deepEqual(collection.deleteMany.mock.calls[0].arguments, removal([first.trip_id, third.trip_id]));
    });

    it("accepts a single write error, not wrapped in an array", async () => {
        const client = fakeClient([[storedRow(first)]], allNames);
        const collection = fakeCollection({
            bulkWrite: async () => {
                throw bulkWriteError({ index: 0, code: 121, errmsg: "Document failed validation" });
            },
        });

        const summary = await reindexer(client, collection).reindex();

        assert.equal(summary.written, 0);
        assert.equal(summary.rejected[0].tripId, first.trip_id);
    });

    it("stops on a MongoDB failure that is not about one document", async () => {
        const client = fakeClient([[storedRow(first)], [storedRow(second)]], allNames);
        const collection = fakeCollection({
            bulkWrite: async () => {
                throw new Error("connection closed");
            },
        });

        await assert.rejects(reindexer(client, collection).reindex(), /connection closed/);
        assert.equal(collection.bulkWrite.mock.callCount(), 1);
        assert.equal(collection.deleteMany.mock.callCount(), 0);
    });

    it("stops on a write concern error, even with document errors", async () => {
        const client = fakeClient([[storedRow(first)]], allNames);
        const error = Object.assign(bulkWriteError([{ index: 0, code: 121, errmsg: "x" }]), {
            writeConcernError: { code: 64 },
        });
        const collection = fakeCollection({
            bulkWrite: async () => {
                throw error;
            },
        });

        await assert.rejects(reindexer(client, collection).reindex(), /bulk write failed/);
        assert.equal(collection.deleteMany.mock.callCount(), 0);
    });

    it("stops when Cassandra fails, without removing anything", async () => {
        const client = { execute: mock.fn(async () => Promise.reject(new Error("NoHostAvailableError"))) };
        const collection = fakeCollection();

        await assert.rejects(reindexer(client, collection).reindex(), /NoHostAvailableError/);
        assert.equal(collection.deleteMany.mock.callCount(), 0);
    });

    it("stops when Cassandra fails on a later page, keeping the documents already there", async () => {
        const client = fakeClient([[storedRow(first)], [storedRow(second)]], allNames);
        const original = client.execute;
        client.execute = mock.fn(async (query, params, options) => {
            if (options?.pageState === 1) throw new Error("ReadTimeout");
            return original(query, params, options);
        });
        const collection = fakeCollection();

        await assert.rejects(reindexer(client, collection).reindex(), /ReadTimeout/);
        assert.equal(collection.bulkWrite.mock.callCount(), 1);
        assert.equal(collection.deleteMany.mock.callCount(), 0);
    });
});
