import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createTripSearchModel, DELETED_STATUS, isRefusedByValidation, TRIPS_SEARCH } from "../../models/tripSearch.model.js";

const TRIP_ID = "6f1c2b9e-8a4d-4c1e-9f3a-2b7d5e8c1a40";
const DRIVER_ID = "0b8e4f6a-3c2d-4e1f-8a7b-9c5d6e2f1a3b";
const UPDATED_AT = new Date("2026-12-18T17:30:00.000Z");
const DOCUMENT = {
    _id: TRIP_ID,
    version: 3,
    seatsLeft: 2,
    driver: { id: DRIVER_ID, name: "Camille", rating: 4, ratingCount: 5 },
    updatedAt: UPDATED_AT,
};

const mongoError = (code) => Object.assign(new Error(`E${code}`), { code });

function setup(collectionOverrides = {}) {
    const collection = {
        updateOne: mock.fn(async () => ({ matchedCount: 1 })),
        updateMany: mock.fn(async () => ({ modifiedCount: 2 })),
        ...collectionOverrides,
    };
    const db = { collection: mock.fn(() => collection) };
    return { collection, db, model: createTripSearchModel(() => db) };
}

/** The filter every write of a trip uses: the copy, unless it is newer than the event. */
const notNewerThan = (version) => ({ _id: TRIP_ID, version: { $not: { $gt: version } } });
/** Same, never on a deleted copy. */
const liveNotNewerThan = (version) => ({ ...notNewerThan(version), status: { $ne: "deleted" } });

describe("tripSearchModel", () => {
    describe("replaceTrip", () => {
        it("replaces a live copy that is not newer, or creates a missing one (upsert)", async () => {
            const { collection, db, model } = setup();

            assert.equal(await model.replaceTrip(DOCUMENT), true);

            assert.equal(db.collection.mock.calls[0].arguments[0], TRIPS_SEARCH);
            const [filter, , options] = collection.updateOne.mock.calls[0].arguments;
            assert.deepEqual(filter, liveNotNewerThan(3));
            assert.deepEqual(options, { upsert: true });
        });

        it("keeps the driver of the copy when it counts more reviews, every value as a $literal", async () => {
            const { collection, model } = setup();

            await model.replaceTrip(DOCUMENT);

            assert.deepEqual(collection.updateOne.mock.calls[0].arguments[1], [
                {
                    $replaceWith: {
                        $mergeObjects: [
                            { $literal: DOCUMENT },
                            {
                                driver: {
                                    $cond: {
                                        if: { $gt: ["$driver.ratingCount", { $literal: 5 }] },
                                        then: "$driver",
                                        else: { $literal: DOCUMENT.driver },
                                    },
                                },
                            },
                        ],
                    },
                },
            ]);
        });

        it("ignores the event when the copy is newer or deleted (duplicate key twice)", async () => {
            const { collection, model } = setup({
                updateOne: mock.fn(async () => {
                    throw mongoError(11000);
                }),
            });

            assert.equal(await model.replaceTrip(DOCUMENT), false);
            assert.equal(collection.updateOne.mock.callCount(), 2);
        });

        it("writes on the second try when another consumer created the trip meanwhile", async () => {
            let calls = 0;
            const { model } = setup({
                updateOne: mock.fn(async () => {
                    calls += 1;
                    if (calls === 1) throw mongoError(11000);
                    return { matchedCount: 1 };
                }),
            });

            assert.equal(await model.replaceTrip(DOCUMENT), true);
        });

        it("passes on any other error, the validation included", async () => {
            const { collection, model } = setup({
                updateOne: mock.fn(async () => {
                    throw mongoError(121);
                }),
            });

            await assert.rejects(model.replaceTrip(DOCUMENT), (err) => isRefusedByValidation(err));
            assert.equal(collection.updateOne.mock.callCount(), 1);
        });
    });

    describe("updateSeats", () => {
        it("sets seatsLeft, version and updatedAt unless the copy is newer or deleted, without upsert", async () => {
            const { collection, model } = setup();

            assert.equal(await model.updateSeats(TRIP_ID, { seatsLeft: 0, version: 4, updatedAt: UPDATED_AT }), true);

            const args = collection.updateOne.mock.calls[0].arguments;
            assert.deepEqual(args, [liveNotNewerThan(4), { $set: { seatsLeft: 0, version: 4, updatedAt: UPDATED_AT } }]);
        });

        it("reports a copy missing or newer", async () => {
            const { model } = setup({ updateOne: mock.fn(async () => ({ matchedCount: 0 })) });

            assert.equal(await model.updateSeats(TRIP_ID, { seatsLeft: 1, version: 2, updatedAt: UPDATED_AT }), false);
        });
    });

    describe("markDeleted", () => {
        it("keeps the copy with the deleted status and its version", async () => {
            const { collection, model } = setup();

            assert.equal(await model.markDeleted(TRIP_ID, { version: 5, updatedAt: UPDATED_AT }), true);

            assert.equal(DELETED_STATUS, "deleted");
            assert.deepEqual(collection.updateOne.mock.calls[0].arguments, [
                notNewerThan(5),
                { $set: { status: "deleted", version: 5, updatedAt: UPDATED_AT } },
            ]);
        });

        it("reports a copy missing or newer", async () => {
            const { model } = setup({ updateOne: mock.fn(async () => ({ matchedCount: 0 })) });

            assert.equal(await model.markDeleted(TRIP_ID, { version: 5, updatedAt: UPDATED_AT }), false);
        });
    });

    describe("updateDriverRating", () => {
        it("updates the trips of the driver that count fewer reviews", async () => {
            const { collection, model } = setup();

            assert.equal(await model.updateDriverRating(DRIVER_ID, { rating: 4.5, ratingCount: 12 }), 2);

            assert.deepEqual(collection.updateMany.mock.calls[0].arguments, [
                { "driver.id": DRIVER_ID, "driver.ratingCount": { $lt: 12 } },
                { $set: { "driver.rating": 4.5, "driver.ratingCount": 12 } },
            ]);
        });
    });

    it("refuses to run before the connection", async () => {
        const model = createTripSearchModel(() => undefined);

        await assert.rejects(model.markDeleted(TRIP_ID, { version: 1, updatedAt: UPDATED_AT }), /MongoDB is not connected/);
    });

    it("tells a validation refusal (121) from other errors", () => {
        assert.equal(isRefusedByValidation(mongoError(121)), true);
        assert.equal(isRefusedByValidation(mongoError(11000)), false);
        assert.equal(isRefusedByValidation(undefined), false);
    });
});
