import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { TRIPS_SEARCH } from "../../models/tripSearch.model.js";
import { createTripStatsModel, driverStatsPipeline, routeStatsPipeline } from "../../models/tripStats.model.js";
import { MongoUnavailableError } from "../../utils/withMongo.js";

const FROM = new Date("2025-12-09T17:00:00.000Z");
const TO = new Date("2026-12-09T17:00:00.000Z");
const DRIVER_ID = "0b8e4f6a-3c2d-4e1f-8a7b-9c5d6e2f1a3b";

function setup(docs = []) {
    const aggregate = mock.fn(() => ({ toArray: async () => docs }));
    const db = { collection: mock.fn(() => ({ aggregate })) };
    return { aggregate, db, model: createTripStatsModel(() => db) };
}

describe("routeStatsPipeline (Q26)", () => {
    const pipeline = routeStatsPipeline({ from: FROM, to: TO, limit: 10 });

    it("starts with a $match on the departure range (index departure_seats), deleted trips left out", () => {
        assert.deepEqual(pipeline[0], {
            $match: { departureTime: { $gte: FROM, $lt: TO }, status: { $ne: "deleted" } },
        });
        assert.equal(Object.keys(pipeline[0].$match)[0], "departureTime");
    });

    it("groups by route: trip count, average price, seats offered and taken", () => {
        assert.deepEqual(pipeline[1].$group, {
            _id: { originCity: "$origin.city", destinationCity: "$destination.city" },
            tripCount: { $sum: 1 },
            avgPrice: { $avg: "$price" },
            seatsOffered: { $sum: "$seatsTotal" },
            seatsTaken: { $sum: { $subtract: ["$seatsTotal", "$seatsLeft"] } },
        });
    });

    it("sorts by trip count then cities, cuts to the limit, returns the fields of the contract only", () => {
        assert.deepEqual(pipeline[2], { $sort: { tripCount: -1, "_id.originCity": 1, "_id.destinationCity": 1 } });
        assert.deepEqual(pipeline[3], { $limit: 10 });
        assert.deepEqual(pipeline[4].$project, {
            _id: 0,
            originCity: "$_id.originCity",
            destinationCity: "$_id.destinationCity",
            tripCount: 1,
            avgPrice: { $round: ["$avgPrice", 2] },
            occupancyRate: { $round: [{ $divide: ["$seatsTaken", "$seatsOffered"] }, 3] },
        });
        assert.equal(pipeline.length, 5);
    });
});

describe("driverStatsPipeline (Q28)", () => {
    const pipeline = driverStatsPipeline(DRIVER_ID);

    it("starts with a $match on driver.id (index driver_id), deleted trips left out", () => {
        assert.deepEqual(pipeline[0], { $match: { "driver.id": DRIVER_ID, status: { $ne: "deleted" } } });
        assert.equal(Object.keys(pipeline[0].$match)[0], "driver.id");
    });

    it("keeps the rating of the copy counting the most reviews", () => {
        assert.deepEqual(pipeline[1].$group.rating, {
            $top: {
                sortBy: { "driver.ratingCount": -1 },
                output: { rating: "$driver.rating", ratingCount: "$driver.ratingCount" },
            },
        });
        assert.deepEqual(pipeline[1].$group.tripCount, { $sum: 1 });
    });

    it("projects the figures of the driver, no name", () => {
        const project = pipeline[2].$project;
        assert.deepEqual(Object.keys(project), [
            "_id",
            "driverId",
            "tripCount",
            "avgPrice",
            "occupancyRate",
            "rating",
            "ratingCount",
        ]);
        assert.equal(project.driverId, "$_id");
        assert.equal(project.rating, "$rating.rating");
    });
});

describe("tripStatsModel", () => {
    it("routeStats aggregates trips_search, from a secondary when there is one", async () => {
        const rows = [{ originCity: "Limoges", destinationCity: "Bordeaux", tripCount: 3 }];
        const { aggregate, db, model } = setup(rows);

        const result = await model.routeStats({ from: FROM, to: TO, limit: 5 });

        assert.equal(result, rows);
        assert.equal(db.collection.mock.calls[0].arguments[0], TRIPS_SEARCH);
        const [pipeline, options] = aggregate.mock.calls[0].arguments;
        assert.deepEqual(pipeline, routeStatsPipeline({ from: FROM, to: TO, limit: 5 }));
        assert.deepEqual(options, { readPreference: "secondaryPreferred" });
    });

    it("routeStats returns an empty list when no trip leaves in the period", async () => {
        const { model } = setup([]);
        assert.deepEqual(await model.routeStats({ from: FROM, to: TO, limit: 5 }), []);
    });

    it("driverStats returns the single group of the driver", async () => {
        const row = { driverId: DRIVER_ID, tripCount: 2 };
        const { aggregate, model } = setup([row]);

        assert.equal(await model.driverStats(DRIVER_ID), row);
        const [pipeline, options] = aggregate.mock.calls[0].arguments;
        assert.deepEqual(pipeline, driverStatsPipeline(DRIVER_ID));
        assert.deepEqual(options, { readPreference: "secondaryPreferred" });
    });

    it("driverStats returns null for a driver with no trip", async () => {
        const { model } = setup([]);
        assert.equal(await model.driverStats(DRIVER_ID), null);
    });

    it("throws MongoUnavailableError when MongoDB is not connected", async () => {
        const model = createTripStatsModel(() => undefined);
        await assert.rejects(model.routeStats({ from: FROM, to: TO, limit: 5 }), MongoUnavailableError);
        await assert.rejects(model.driverStats(DRIVER_ID), MongoUnavailableError);
    });
});
