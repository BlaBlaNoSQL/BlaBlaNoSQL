import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { reviewModel, createReviewModel } from "../../models/review.model.js";

const { consistencies, Long, Uuid } = cassandra.types;

const TRIP = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const DRIVER = "d0000000-0000-4000-8000-000000000001";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const REVIEW = "c0000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-18T17:30:00.000Z");

/** A driver result: wasApplied() reads the [applied] column, first() the first row. */
function result(rows = [], applied) {
    return {
        rows,
        first: () => rows[0] ?? null,
        wasApplied: () => applied ?? rows[0]?.["[applied]"] ?? true,
    };
}

function setup(...answers) {
    const execute = mock.fn(async () => answers.shift() ?? result());
    return { execute, model: createReviewModel(() => ({ execute })) };
}

const call = (execute, i = 0) => {
    const [query, params, options] = execute.mock.calls[i].arguments;
    return { query, params: params.map((p) => (p instanceof Uuid ? p.toString() : p)), options };
};

const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };
const SERIAL = { prepare: true, consistency: consistencies.serial };
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };
const ONE = { prepare: true, consistency: consistencies.localOne };

/** Alice, passenger, rates the driver of the trip. */
const REVIEW_IN = {
    reviewId: REVIEW,
    tripId: TRIP,
    authorId: ALICE,
    targetUserId: DRIVER,
    authorRole: "passenger",
    rating: 4,
    comment: "Ponctuel",
    createdAt: NOW,
};
const TRIP_ROW = {
    trip_id: Uuid.fromString(TRIP),
    author_id: Uuid.fromString(ALICE),
    target_id: Uuid.fromString(DRIVER),
    review_id: Uuid.fromString(REVIEW),
    author_role: "passenger",
    rating: 4,
    comment: "Ponctuel",
    created_at: NOW,
};

describe("reviewModel", () => {
    describe("right to rate", () => {
        it("reads the driver and status of the trip at LOCAL_QUORUM", async () => {
            const { execute, model } = setup(result([{ driver_id: Uuid.fromString(DRIVER), status: "completed" }]), result([]));

            assert.deepEqual(await model.findTrip(TRIP), { driverId: DRIVER, status: "completed" });
            assert.equal(await model.findTrip(TRIP), null);
            const { query, params, options } = call(execute);
            assert.equal(query, "SELECT driver_id, status FROM trips WHERE trip_id = ?");
            assert.deepEqual(params, [TRIP]);
            assert.deepEqual(options, QUORUM);
        });

        it("reads the status of the booking of a user on the trip, null when there is none", async () => {
            const { execute, model } = setup(result([{ status: "confirmed" }]), result([]), result([{ status: null }]));

            assert.equal(await model.findBookingStatus(TRIP, ALICE), "confirmed");
            assert.equal(await model.findBookingStatus(TRIP, ALICE), null);
            assert.equal(await model.findBookingStatus(TRIP, ALICE), null);
            const { query, params, options } = call(execute);
            assert.equal(query, "SELECT status FROM bookings_by_trip WHERE trip_id = ? AND user_id = ?");
            assert.deepEqual(params, [TRIP, ALICE]);
            assert.deepEqual(options, QUORUM);
        });
    });

    describe("reviews_by_trip (Q17)", () => {
        it("claims the review once, as a lightweight transaction", async () => {
            const { execute, model } = setup(result([{ "[applied]": true }]));

            assert.deepEqual(await model.insertTripReview(REVIEW_IN), { applied: true, existing: null });
            const { query, params, options } = call(execute);
            assert.equal(
                query,
                "INSERT INTO reviews_by_trip (trip_id, author_id, target_id, review_id, author_role, rating, comment, created_at) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?) IF NOT EXISTS",
            );
            assert.deepEqual(params, [TRIP, ALICE, DRIVER, REVIEW, "passenger", 4, "Ponctuel", NOW]);
            assert.deepEqual(options, LWT);
        });

        it("sends a missing comment as null", async () => {
            const { execute, model } = setup(result([{ "[applied]": true }]));

            await model.insertTripReview({ ...REVIEW_IN, comment: undefined });
            assert.equal(call(execute).params[6], null);
        });

        it("returns the review already there when the claim is refused", async () => {
            const { model } = setup(result([{ "[applied]": false, ...TRIP_ROW, comment: null }]));

            assert.deepEqual(await model.insertTripReview(REVIEW_IN), {
                applied: false,
                existing: { ...REVIEW_IN, comment: null },
            });
        });

        it("returns no existing review when the refused answer carries none", async () => {
            const { model } = setup(result([{ "[applied]": false }]), result([], false));

            assert.deepEqual(await model.insertTripReview(REVIEW_IN), { applied: false, existing: null });
            assert.deepEqual(await model.insertTripReview(REVIEW_IN), { applied: false, existing: null });
        });

        it("reads the review in SERIAL to settle a doubt", async () => {
            const { execute, model } = setup(result([TRIP_ROW]), result([]));

            assert.deepEqual(await model.findTripReview(TRIP, ALICE, DRIVER), REVIEW_IN);
            assert.equal(await model.findTripReview(TRIP, ALICE, DRIVER), null);
            const { query, params, options } = call(execute);
            assert.match(query, /^SELECT .* FROM reviews_by_trip WHERE trip_id = \? AND author_id = \? AND target_id = \?$/);
            assert.deepEqual(params, [TRIP, ALICE, DRIVER]);
            assert.deepEqual(options, SERIAL);
        });
    });

    describe("reviews_by_user (Q18)", () => {
        it("writes the review in the list of its target with a plain write", async () => {
            const { execute, model } = setup();

            await model.writeUserReview(REVIEW_IN);
            const { query, params, options } = call(execute);
            assert.equal(
                query,
                "INSERT INTO reviews_by_user (target_user_id, created_at, review_id, trip_id, author_id, author_role, rating, comment) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            );
            assert.doesNotMatch(query, /IF/);
            assert.deepEqual(params, [DRIVER, NOW, REVIEW, TRIP, ALICE, "passenger", 4, "Ponctuel"]);
            assert.deepEqual(options, QUORUM);
        });

        it("lists the reviews received by a user one page at a time", async () => {
            const row = {
                review_id: Uuid.fromString(REVIEW),
                trip_id: Uuid.fromString(TRIP),
                author_id: Uuid.fromString(ALICE),
                author_role: "passenger",
                rating: 4,
                comment: undefined,
                created_at: NOW,
            };
            const { execute, model } = setup({ ...result([row]), pageState: "00ff" }, result([]));

            assert.deepEqual(await model.findByUser(DRIVER, { limit: 5, cursor: "00aa" }), {
                items: [
                    {
                        id: REVIEW,
                        tripId: TRIP,
                        authorId: ALICE,
                        authorRole: "passenger",
                        rating: 4,
                        comment: null,
                        createdAt: NOW,
                    },
                ],
                nextCursor: "00ff",
            });
            const { query, params, options } = call(execute);
            assert.match(query, /^SELECT review_id, .* FROM reviews_by_user WHERE target_user_id = \?$/);
            assert.deepEqual(params, [DRIVER]);
            assert.deepEqual(options, { ...ONE, fetchSize: 5, pageState: "00aa" });
            assert.deepEqual(await model.findByUser(DRIVER), { items: [], nextCursor: null });
            assert.deepEqual(call(execute, 1).options, { ...ONE, fetchSize: 20 });
        });
    });

    describe("user_rating (Q19)", () => {
        it("increments the counters with a Long, never marked idempotent", async () => {
            const { execute, model } = setup();

            await model.addRating(DRIVER, 4);
            const { query, params, options } = call(execute);
            assert.equal(
                query,
                "UPDATE user_rating SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE user_id = ?",
            );
            assert.ok(params[0] instanceof Long);
            assert.equal(params[0].toNumber(), 4);
            assert.equal(params[1], DRIVER);
            assert.notEqual(options.isIdempotent, true);
            assert.deepEqual({ ...options, isIdempotent: undefined }, { ...QUORUM, isIdempotent: undefined });
        });

        it("reads the counters as numbers, 0 and 0 when there are none", async () => {
            const { execute, model } = setup(
                result([{ rating_sum: Long.fromNumber(13), rating_count: Long.fromNumber(3) }]),
                result([]),
                result([{ rating_sum: null, rating_count: null }]),
            );

            assert.deepEqual(await model.findRating(DRIVER), { sum: 13, count: 3 });
            assert.deepEqual(await model.findRating(DRIVER, { quorum: true }), { sum: 0, count: 0 });
            assert.deepEqual(await model.findRating(DRIVER), { sum: 0, count: 0 });
            const { query, params, options } = call(execute);
            assert.equal(query, "SELECT rating_sum, rating_count FROM user_rating WHERE user_id = ?");
            assert.deepEqual(params, [DRIVER]);
            assert.deepEqual(options, ONE); // public read (Q19)
            assert.deepEqual(call(execute, 1).options, QUORUM); // read back after one's own increment
        });
    });

    it("refuses an id that is not a uuid before sending anything", async () => {
        const { execute, model } = setup();

        await assert.rejects(model.findTrip("42"), /reviewModel expects tripId to be a uuid/);
        await assert.rejects(model.findBookingStatus(TRIP, undefined), /userId to be a uuid/);
        await assert.rejects(model.insertTripReview({ ...REVIEW_IN, authorId: "x" }), /authorId to be a uuid/);
        await assert.rejects(model.insertTripReview({ ...REVIEW_IN, reviewId: "x" }), /reviewId to be a uuid/);
        await assert.rejects(model.findTripReview(TRIP, ALICE, "x"), /targetUserId to be a uuid/);
        await assert.rejects(model.writeUserReview({ ...REVIEW_IN, targetUserId: "x" }), /targetUserId/);
        await assert.rejects(model.addRating("x", 4), /userId to be a uuid/);
        await assert.rejects(model.findRating("x"), /userId to be a uuid/);
        await assert.rejects(model.findByUser("nope"), /userId to be a uuid/);
        assert.equal(execute.mock.callCount(), 0);
    });

    it("refuses a rating that is not an integer from 1 to 5 before sending anything", async () => {
        const { execute, model } = setup();

        for (const rating of [0, 6, -1, 3.5, "4", undefined, null]) {
            const message = /reviewModel expects rating to be an integer from 1 to 5/;
            await assert.rejects(model.insertTripReview({ ...REVIEW_IN, rating }), message);
            await assert.rejects(model.writeUserReview({ ...REVIEW_IN, rating }), message);
            await assert.rejects(model.addRating(DRIVER, rating), message);
        }
        assert.equal(execute.mock.callCount(), 0);
    });

    it("refuses an author role other than driver or passenger before sending anything", async () => {
        const { execute, model } = setup();

        for (const authorRole of ["admin", "Driver", "", undefined]) {
            await assert.rejects(model.insertTripReview({ ...REVIEW_IN, authorRole }), /authorRole to be 'driver' or/);
            await assert.rejects(model.writeUserReview({ ...REVIEW_IN, authorRole }), /authorRole/);
        }
        assert.equal(execute.mock.callCount(), 0);
    });

    it("lets a Cassandra error through", async () => {
        const down = new cassandra.errors.NoHostAvailableError({});
        const execute = mock.fn(async () => Promise.reject(down));

        await assert.rejects(createReviewModel(() => ({ execute })).addRating(DRIVER, 5), (err) => err === down);
    });

    it("exports a model bound to the shared client", () => {
        assert.equal(typeof reviewModel.insertTripReview, "function");
    });
});
