import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { TRIPS_SEARCH } from "../../models/tripSearch.model.js";
import { CITY_COLLATION, createTripSearchQueryModel, searchFilter } from "../../models/tripSearchQuery.model.js";
import { MongoUnavailableError } from "../../utils/withMongo.js";

const AFTER = new Date("2026-12-17T23:00:00.000Z");
const BEFORE = new Date("2026-12-18T23:00:00.000Z");
const DOCS = [{ _id: "a" }];

function setup() {
    const find = mock.fn(() => ({ toArray: async () => DOCS }));
    const aggregate = mock.fn(() => ({ toArray: async () => DOCS }));
    const db = { collection: mock.fn(() => ({ find, aggregate })) };
    return { aggregate, db, find, model: createTripSearchQueryModel(() => db) };
}

describe("searchFilter", () => {
    it("keeps planned trips leaving in [after, before), nothing else when no filter is given", () => {
        assert.deepEqual(searchFilter({ after: AFTER, before: BEFORE }), {
            status: "planned",
            departureTime: { $gte: AFTER, $lt: BEFORE },
        });
    });

    it("has no upper bound without before", () => {
        assert.deepEqual(searchFilter({ after: AFTER }).departureTime, { $gte: AFTER });
    });

    it("adds each filter given, false and 0 included, field by field", () => {
        assert.deepEqual(
            searchFilter({
                after: AFTER,
                priceMax: 0,
                seatsMin: 2,
                minRating: 4.5,
                pets: false,
                smoking: true,
                luggage: "large",
            }),
            {
                status: "planned",
                departureTime: { $gte: AFTER },
                price: { $lte: 0 },
                seatsLeft: { $gte: 2 },
                "driver.rating": { $gte: 4.5 },
                "options.pets": false,
                "options.smoking": true,
                "options.luggage": "large",
            },
        );
    });
});

describe("tripSearchQueryModel", () => {
    it("findByRoute (Q11): cities, filters, sort, limit and the collation of the route index", async () => {
        const { db, find, model } = setup();

        const docs = await model.findByRoute({
            from: "Limoges",
            to: "Bordeaux",
            after: AFTER,
            before: BEFORE,
            priceMax: 20,
            sort: "departureTime",
            limit: 50,
        });

        assert.equal(docs, DOCS);
        assert.equal(db.collection.mock.calls[0].arguments[0], TRIPS_SEARCH);
        const [filter, options] = find.mock.calls[0].arguments;
        assert.deepEqual(filter, {
            "origin.city": "Limoges",
            "destination.city": "Bordeaux",
            status: "planned",
            departureTime: { $gte: AFTER, $lt: BEFORE },
            price: { $lte: 20 },
        });
        assert.deepEqual(options.sort, { departureTime: 1, price: 1 });
        assert.equal(options.limit, 50);
        assert.deepEqual(options.collation, { locale: "fr", strength: 1, alternate: "shifted" });
        assert.equal(options.collation, CITY_COLLATION);
        assert.equal(options.projection.version, undefined);
        assert.equal(options.projection.price, 1);
    });

    it("findByRoute: sorts by price or by rating, ties by departure then id", async () => {
        const { find, model } = setup();
        await model.findByRoute({ from: "A", to: "B", after: AFTER, sort: "price", limit: 1 });
        await model.findByRoute({ from: "A", to: "B", after: AFTER, sort: "rating", limit: 1 });
        assert.deepEqual(find.mock.calls[0].arguments[1].sort, { price: 1, departureTime: 1, _id: 1 });
        assert.deepEqual(find.mock.calls[1].arguments[1].sort, { "driver.rating": -1, departureTime: 1, _id: 1 });
    });

    it("findNearby (Q12): $geoNear on origin.location in metres, then sort, limit and projection", async () => {
        const { aggregate, model } = setup();

        await model.findNearby({ lat: 45.83, lon: 1.26, radiusKm: 10, after: AFTER, seatsMin: 1, sort: "price", limit: 20 });

        const [geoNear, sort, limit, project] = aggregate.mock.calls[0].arguments[0];
        assert.deepEqual(geoNear.$geoNear, {
            near: { type: "Point", coordinates: [1.26, 45.83] },
            key: "origin.location",
            distanceField: "distanceMeters",
            maxDistance: 10000,
            spherical: true,
            query: { status: "planned", departureTime: { $gte: AFTER }, seatsLeft: { $gte: 1 } },
        });
        assert.deepEqual(sort, { $sort: { price: 1, departureTime: 1, _id: 1 } });
        assert.deepEqual(limit, { $limit: 20 });
        assert.equal(project.$project.distanceMeters, 1);
    });

    it("fails as an outage when MongoDB is not connected", async () => {
        const model = createTripSearchQueryModel(() => undefined);
        await assert.rejects(
            model.findByRoute({ from: "A", to: "B", after: AFTER, sort: "price", limit: 1 }),
            MongoUnavailableError,
        );
        await assert.rejects(
            model.findNearby({ lat: 0, lon: 0, radiusKm: 1, after: AFTER, sort: "price", limit: 1 }),
            MongoUnavailableError,
        );
    });
});
