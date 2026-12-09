import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createExplainingDb, formatSummary, summarizePlan, usesIndex } from "../lib/mongoExplain.js";

const ixscan = (indexName) => ({ stage: "IXSCAN", indexName, keyPattern: {} });
const fetch = (inputStage) => ({ stage: "FETCH", inputStage });
const stats = { nReturned: 2, totalKeysExamined: 3, totalDocsExamined: 3, executionStages: { stage: "LIMIT" } };

/** find().explain() of the classic engine: Q11 sorted by departureTime, the order of the index. */
const classicFind = {
    queryPlanner: { winningPlan: { stage: "LIMIT", inputStage: fetch(ixscan("route_departure_price")) } },
    executionStats: stats,
};

/** find().explain() of the slot based engine: the tree is under queryPlan; Q11 sorted by price sorts in memory. */
const slotBasedFind = {
    queryPlanner: {
        winningPlan: {
            queryPlan: { stage: "SORT", inputStage: fetch(ixscan("route_departure_price")) },
            slotBasedPlan: { slots: "", stages: "" },
        },
    },
    executionStats: stats,
};

/** aggregate().explain() with the query part under $cursor: Q26. */
const cursorAggregate = {
    stages: [
        {
            $cursor: {
                queryPlanner: { winningPlan: fetch(ixscan("departure_seats")) },
                executionStats: { nReturned: 5, totalKeysExamined: 6, totalDocsExamined: 5 },
            },
        },
        { $group: {} },
        { $sort: {} },
        { $limit: 10 },
        { $project: {} },
    ],
};

/** $geoNear: Q12, the 2dsphere index named on the geo stage and on its index scans. */
const geoNear = {
    stages: [
        {
            $geoNearCursor: {
                queryPlanner: {
                    winningPlan: {
                        stage: "GEO_NEAR_2DSPHERE",
                        indexName: "origin_location_2dsphere",
                        inputStages: [fetch(ixscan("origin_location_2dsphere")), fetch(ixscan("origin_location_2dsphere"))],
                    },
                },
                executionStats: { nReturned: 1, totalKeysExamined: 4, totalDocsExamined: 2 },
            },
        },
        { $sort: {} },
        { $limit: 50 },
    ],
};

const collectionScan = { queryPlanner: { winningPlan: { stage: "COLLSCAN" } }, executionStats: stats };

describe("summarizePlan", () => {
    it("lists the stages of a classic plan, parent first, with the index read and the figures", () => {
        assert.deepEqual(summarizePlan(classicFind), {
            plan: "LIMIT <- FETCH <- IXSCAN",
            stages: ["LIMIT", "FETCH", "IXSCAN"],
            indexes: ["route_departure_price"],
            pipeline: [],
            collectionScan: false,
            memorySort: false,
            nReturned: 2,
            keysExamined: 3,
            docsExamined: 3,
        });
    });

    it("reads the plan of the slot based engine under queryPlan and sees the sort in memory", () => {
        const summary = summarizePlan(slotBasedFind);
        assert.equal(summary.plan, "SORT <- FETCH <- IXSCAN");
        assert.deepEqual(summary.stages, ["SORT", "FETCH", "IXSCAN"]);
        assert.equal(summary.memorySort, true);
    });

    it("finds the plan under $cursor and lists the aggregation stages after it", () => {
        const summary = summarizePlan(cursorAggregate);
        assert.deepEqual(summary.indexes, ["departure_seats"]);
        assert.deepEqual(summary.pipeline, ["$group", "$sort", "$limit", "$project"]);
        // the groups are sorted after the index: no index gives that order
        assert.equal(summary.memorySort, true);
        assert.equal(summary.nReturned, 5);
        assert.equal(summary.docsExamined, 5);
    });

    it("walks every input stage of $geoNear, counts the identical ones and names its index once", () => {
        const summary = summarizePlan(geoNear);
        assert.equal(summary.plan, "GEO_NEAR_2DSPHERE <- 2 × (FETCH <- IXSCAN)");
        assert.deepEqual(summary.stages, ["GEO_NEAR_2DSPHERE", "FETCH", "IXSCAN", "FETCH", "IXSCAN"]);
        assert.deepEqual(summary.indexes, ["origin_location_2dsphere"]);
        assert.deepEqual(summary.pipeline, ["$sort", "$limit"]);
    });

    it("lists different sibling inputs between brackets", () => {
        const union = { queryPlanner: { winningPlan: { stage: "OR", inputStages: [ixscan("a"), fetch(ixscan("b"))] } } };
        assert.equal(summarizePlan(union).plan, "OR <- [IXSCAN, FETCH <- IXSCAN]");
    });

    it("flags a collection scan and gives null figures when executionStats is missing", () => {
        const summary = summarizePlan({ queryPlanner: collectionScan.queryPlanner });
        assert.equal(summary.collectionScan, true);
        assert.deepEqual(summary.indexes, []);
        assert.equal(summary.nReturned, null);
    });

    it("refuses an output without a winning plan", () => {
        assert.throws(() => summarizePlan({ ok: 1 }), /without winningPlan/);
    });
});

describe("usesIndex", () => {
    it("accepts the expected index only, and never a collection scan", () => {
        assert.equal(usesIndex(summarizePlan(classicFind), "route_departure_price"), true);
        assert.equal(usesIndex(summarizePlan(classicFind), "driver_id"), false);
        assert.equal(usesIndex(summarizePlan(collectionScan), "route_departure_price"), false);
        const mixed = { ...summarizePlan(classicFind), collectionScan: true };
        assert.equal(usesIndex(mixed, "route_departure_price"), false);
    });
});

describe("formatSummary", () => {
    it("prints the verdict, the plan, the indexes and the figures", () => {
        const lines = formatSummary({
            label: "Q26 route stats",
            expectedIndex: "departure_seats",
            summary: summarizePlan(cursorAggregate),
        });
        assert.deepEqual(lines, [
            "Q26 route stats: OK (expected index: departure_seats)",
            "  plan: FETCH <- IXSCAN | then $group, $sort, $limit, $project",
            "  indexes read: departure_seats; sort in memory: yes",
            "  nReturned 5, keysExamined 6, docsExamined 5",
        ]);
    });

    it("says KO and none when the collection is read whole", () => {
        const [verdict, , indexes] = formatSummary({
            label: "Q28 driver stats",
            expectedIndex: "driver_id",
            summary: summarizePlan(collectionScan),
        });
        assert.equal(verdict, "Q28 driver stats: KO (expected index: driver_id)");
        assert.equal(indexes, "  indexes read: none; sort in memory: no");
    });
});

describe("createExplainingDb", () => {
    /** Fake Db: each cursor answers explain() with a plan naming the call, and must never be read. */
    function fakeDb() {
        const cursor = (kind, args) => ({
            explain: mock.fn(async (verbosity) => ({ kind, args, verbosity })),
            toArray: () => assert.fail("documents read instead of the plan"),
        });
        const collection = {
            find: mock.fn((filter, options) => cursor("find", [filter, options])),
            aggregate: mock.fn((pipeline, options) => cursor("aggregate", [pipeline, options])),
        };
        return { collection: mock.fn(() => collection), real: collection };
    }

    it("records the executionStats plan of each find and aggregate, with their arguments, and returns no document", async () => {
        const db = fakeDb();
        const explaining = createExplainingDb(db);
        const trips = explaining.db.collection("trips_search");

        assert.deepEqual(await trips.find({ price: { $lte: 20 } }, { limit: 5 }).toArray(), []);
        assert.deepEqual(await trips.aggregate([{ $match: {} }], { readPreference: "secondaryPreferred" }).toArray(), []);

        assert.equal(db.collection.mock.calls[0].arguments[0], "trips_search");
        assert.deepEqual(explaining.plans, [
            { kind: "find", args: [{ price: { $lte: 20 } }, { limit: 5 }], verbosity: "executionStats" },
            {
                kind: "aggregate",
                args: [[{ $match: {} }], { readPreference: "secondaryPreferred" }],
                verbosity: "executionStats",
            },
        ]);
    });

    it("starts with no plan", () => {
        assert.deepEqual(createExplainingDb(fakeDb()).plans, []);
    });
});
