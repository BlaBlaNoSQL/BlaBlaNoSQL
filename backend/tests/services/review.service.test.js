import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { average, createReviewService, MAX_SENDS } from "../../services/review.service.js";

const TRIP = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const DRIVER = "d0000000-0000-4000-8000-000000000001";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOB = "a0000000-0000-4000-8000-000000000002";
const GHOST = "a0000000-0000-4000-8000-0000000000ff";
const NOW = new Date("2026-12-18T17:30:00.000Z");

const timeout = () => new cassandra.errors.OperationTimedOutError("Client timeout");
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Key of the counters of one user in one role, as in user_rating. */
const as = (userId, role) => `${userId}/${role}`;

/**
 * In-memory stand-in for reviewModel, tripModel and tripParticipantModel. insertTripReview is atomic, like a lightweight transaction, and yields once
 * before running so that concurrent requests interleave as they would against a real cluster.
 */
function fakeCassandra({ status = "done", bookings = { [ALICE]: "confirmed" } } = {}) {
    const db = { trip: { driverId: DRIVER, status }, bookings, byTrip: new Map(), byUser: [], ratings: new Map() };
    const key = (tripId, authorId, targetUserId) => `${tripId}/${authorId}/${targetUserId}`;
    const trips = { findById: mock.fn(async () => db.trip && { ...db.trip }) };
    const participants = { findBookingStatus: mock.fn(async (tripId, userId) => db.bookings[userId] ?? null) };
    const model = {
        insertTripReview: mock.fn(async (review) => {
            await tick();
            const k = key(review.tripId, review.authorId, review.targetUserId);
            const existing = db.byTrip.get(k);
            if (existing) return { applied: false, existing: { ...existing } };
            db.byTrip.set(k, { ...review });
            return { applied: true, existing: null };
        }),
        findTripReview: mock.fn(async (tripId, authorId, targetUserId) => {
            const review = db.byTrip.get(key(tripId, authorId, targetUserId));
            return review ? { ...review } : null;
        }),
        // Same key, same values: a copy written again replaces itself, as in Cassandra
        writeUserReview: mock.fn(async (review) => {
            db.byUser = [...db.byUser.filter((r) => r.reviewId !== review.reviewId), { ...review }];
        }),
        addRating: mock.fn(async (userId, role, rating) => {
            const { sum, count } = db.ratings.get(as(userId, role)) ?? { sum: 0, count: 0 };
            db.ratings.set(as(userId, role), { sum: sum + rating, count: count + 1 });
        }),
        findRating: mock.fn(async (userId, role) => ({ ...(db.ratings.get(as(userId, role)) ?? { sum: 0, count: 0 }) })),
        findByUser: mock.fn(async () => ({ items: [], nextCursor: null })),
    };
    return { db, model, trips, participants };
}

function setup(state) {
    const { db, model, trips, participants } = fakeCassandra(state);
    const events = { publish: mock.fn(async () => "1-0") };
    let n = 0;
    const newId = () => `e0000000-0000-4000-8000-00000000000${++n}`;
    const users = { findById: mock.fn(async (id) => (id === GHOST ? null : { firstName: "Alice", lastName: "Martin" })) };
    const service = createReviewService({ reviews: model, trips, participants, users, events, newId, now: () => NOW });
    return { db, model, trips, participants, users, events, service };
}

const ask = (authorId, targetUserId, rating = 4, comment = "Très bon trajet") => ({
    tripId: TRIP,
    authorId,
    targetUserId,
    rating,
    comment,
});
const published = (events) => events.publish.mock.calls.map((call) => call.arguments[0]);

describe("reviewService.create (Q17)", () => {
    it("lets the driver review a passenger and counts it as a passenger rating, without event", async () => {
        const { db, model, events, service } = setup();

        const review = await service.create(ask(DRIVER, ALICE, 5));

        assert.deepEqual(review, {
            id: "e0000000-0000-4000-8000-000000000001",
            tripId: TRIP,
            authorId: DRIVER,
            targetUserId: ALICE,
            authorRole: "driver",
            rating: 5,
            comment: "Très bon trajet",
            createdAt: NOW,
        });
        assert.equal(db.byUser.length, 1);
        assert.deepEqual(db.ratings.get(as(ALICE, "passenger")), { sum: 5, count: 1 });
        assert.equal(db.ratings.has(as(ALICE, "driver")), false);
        // trips_search and drivers:rating only use the driver rating
        assert.equal(events.publish.mock.callCount(), 0);
        assert.equal(model.findRating.mock.callCount(), 0);
    });

    it("counts a review of the driver as a driver rating and publishes review.created", async () => {
        const { db, events, service } = setup();

        const review = await service.create(ask(ALICE, DRIVER, 5));

        assert.deepEqual(db.ratings.get(as(DRIVER, "driver")), { sum: 5, count: 1 });
        assert.deepEqual(published(events), [
            {
                type: "review.created",
                id: review.id,
                occurredAt: "2026-12-18T17:30:00.000Z",
                payload: { targetUserId: DRIVER, rating: 5, ratingCount: 1 },
            },
        ]);
    });

    it("lets a passenger review the driver, with a null comment when none is given", async () => {
        const { db, model, participants, service } = setup();
        db.ratings.set(as(DRIVER, "driver"), { sum: 9, count: 2 });

        // A default parameter would replace an explicit undefined: drop the field instead
        const { comment, ...noComment } = ask(ALICE, DRIVER, 5);
        assert.ok(comment);

        const review = await service.create(noComment);

        assert.equal(review.authorRole, "passenger");
        assert.equal(review.comment, null);
        assert.equal(model.insertTripReview.mock.calls[0].arguments[0].comment, null);
        assert.deepEqual(db.ratings.get(as(DRIVER, "driver")), { sum: 14, count: 3 });
        // Only the author is not the driver: one booking status read
        assert.equal(participants.findBookingStatus.mock.callCount(), 1);
    });

    it("publishes the average rounded to 2 decimals", async () => {
        const { db, events, service } = setup();
        db.ratings.set(as(DRIVER, "driver"), { sum: 9, count: 2 });

        await service.create(ask(ALICE, DRIVER, 5));

        assert.deepEqual(published(events)[0].payload, { targetUserId: DRIVER, rating: 4.67, ratingCount: 3 });
    });

    it("lets only one of two simultaneous reviews by the same author through, counted once", async () => {
        const { db, events, service } = setup();

        const results = await Promise.allSettled([service.create(ask(DRIVER, ALICE)), service.create(ask(DRIVER, ALICE))]);

        const ok = results.filter((r) => r.status === "fulfilled");
        const refused = results.filter((r) => r.status === "rejected");
        assert.equal(ok.length, 1);
        assert.equal(refused.length, 1);
        assert.equal(refused[0].reason.status, 409);
        assert.equal(refused[0].reason.code, "ALREADY_REVIEWED");
        assert.deepEqual(db.ratings.get(as(ALICE, "passenger")), { sum: 4, count: 1 });
        assert.equal(db.byUser.length, 1);
        assert.equal(events.publish.mock.callCount(), 0);
    });

    it("refuses a second review afterwards with 409 ALREADY_REVIEWED, rewriting the copy of the first one", async () => {
        const { db, model, service } = setup();
        const first = await service.create(ask(DRIVER, ALICE));

        await assert.rejects(service.create(ask(DRIVER, ALICE, 1)), { status: 409, code: "ALREADY_REVIEWED" });
        assert.equal(model.writeUserReview.mock.callCount(), 2);
        assert.equal(model.writeUserReview.mock.calls[1].arguments[0].reviewId, first.id);
        assert.equal(model.writeUserReview.mock.calls[1].arguments[0].rating, 4);
        assert.deepEqual(db.ratings.get(as(ALICE, "passenger")), { sum: 4, count: 1 });
    });

    it("repairs a copy lost by a former request when the client tries again", async (t) => {
        t.mock.method(console, "error", () => {});
        const { db, model, service } = setup();
        model.writeUserReview.mock.mockImplementationOnce(async () => {
            throw new cassandra.errors.NoHostAvailableError({});
        });
        await assert.rejects(service.create(ask(DRIVER, ALICE)), { status: 503 });
        assert.equal(db.byUser.length, 0);

        await assert.rejects(service.create(ask(DRIVER, ALICE)), { status: 409, code: "ALREADY_REVIEWED" });
        assert.equal(db.byUser.length, 1);
        assert.equal(db.byUser[0].reviewId, "e0000000-0000-4000-8000-000000000001");
        assert.equal(db.byUser[0].createdAt, NOW);
    });

    it("refuses a review of oneself with 400 before any read", async () => {
        const { trips, service } = setup();

        await assert.rejects(service.create(ask(ALICE, ALICE.toUpperCase())), {
            status: 400,
            code: "VALIDATION_ERROR",
            message: "You cannot review yourself",
        });
        assert.equal(trips.findById.mock.callCount(), 0);
    });

    it("answers 404 TRIP_NOT_FOUND for an unknown trip", async () => {
        const { db, model, service } = setup();
        db.trip = null;

        await assert.rejects(service.create(ask(DRIVER, ALICE)), { status: 404, code: "TRIP_NOT_FOUND" });
        assert.equal(model.insertTripReview.mock.callCount(), 0);
    });

    for (const status of ["planned", "in_progress", "cancelled"]) {
        it(`answers 409 TRIP_NOT_DONE for a ${status} trip`, async () => {
            const { model, service } = setup({ status });

            await assert.rejects(service.create(ask(DRIVER, ALICE)), {
                status: 409,
                code: "TRIP_NOT_DONE",
                message: "You can review only once the trip is done",
            });
            assert.equal(model.insertTripReview.mock.callCount(), 0);
        });
    }

    for (const booking of ["pending", "cancelled", undefined]) {
        it(`answers 403 to an author whose booking is ${booking ?? "absent"}`, async () => {
            const { model, service } = setup({ bookings: { [ALICE]: booking } });

            await assert.rejects(service.create(ask(ALICE, DRIVER)), {
                status: 403,
                message: "You did not take part in this trip",
            });
            assert.equal(model.insertTripReview.mock.callCount(), 0);
        });

        it(`answers 403 to the driver for a target whose booking is ${booking ?? "absent"}`, async () => {
            const { model, service } = setup({ bookings: { [BOB]: booking } });

            await assert.rejects(service.create(ask(DRIVER, BOB)), {
                status: 403,
                message: "You can only review the driver of this trip, or one of its passengers if you drove it",
            });
            assert.equal(model.insertTripReview.mock.callCount(), 0);
        });
    }

    it("answers 403 to a passenger who reviews another passenger", async () => {
        const { model, service } = setup({ bookings: { [ALICE]: "confirmed", [BOB]: "confirmed" } });

        await assert.rejects(service.create(ask(ALICE, BOB)), {
            status: 403,
            message: "You can only review the driver of this trip, or one of its passengers if you drove it",
        });
        assert.equal(model.insertTripReview.mock.callCount(), 0);
    });

    it("lowercases the ids", async () => {
        const { model, participants, service } = setup();

        const review = await service.create({ ...ask(DRIVER.toUpperCase(), ALICE.toUpperCase()), tripId: TRIP.toUpperCase() });

        assert.deepEqual([review.tripId, review.authorId, review.targetUserId], [TRIP, DRIVER, ALICE]);
        assert.deepEqual(participants.findBookingStatus.mock.calls[0].arguments, [TRIP, ALICE]);
        assert.deepEqual(model.addRating.mock.calls[0].arguments, [ALICE, "passenger", 4]);
    });

    it("goes on once when a timed-out insert was applied after all", async () => {
        const { db, model, service } = setup();
        model.insertTripReview.mock.mockImplementationOnce(async (review) => {
            db.byTrip.set(`${TRIP}/${DRIVER}/${ALICE}`, { ...review });
            throw timeout();
        });

        const review = await service.create(ask(DRIVER, ALICE));

        assert.equal(review.authorRole, "driver");
        assert.equal(model.insertTripReview.mock.callCount(), 1);
        assert.equal(model.findTripReview.mock.callCount(), 1);
        assert.deepEqual(db.ratings.get(as(ALICE, "passenger")), { sum: 4, count: 1 });
    });

    it("sends the insert again when a timed-out one was not applied", async () => {
        const { db, model, service } = setup();
        model.insertTripReview.mock.mockImplementationOnce(async () => {
            throw timeout();
        });

        await service.create(ask(DRIVER, ALICE));

        assert.equal(model.insertTripReview.mock.callCount(), 2);
        assert.equal(db.byTrip.size, 1);
        assert.equal(model.addRating.mock.callCount(), 1);
    });

    it("answers 409 when the read after a timeout finds another review", async () => {
        const { db, model, service } = setup();
        model.insertTripReview.mock.mockImplementationOnce(async (review) => {
            db.byTrip.set(`${TRIP}/${DRIVER}/${ALICE}`, { ...review, reviewId: "e0000000-0000-4000-8000-0000000000aa" });
            throw timeout();
        });

        await assert.rejects(service.create(ask(DRIVER, ALICE)), { status: 409, code: "ALREADY_REVIEWED" });
        // The copy written is that of the review found, not of the refused one
        assert.equal(model.writeUserReview.mock.callCount(), 1);
        assert.equal(model.writeUserReview.mock.calls[0].arguments[0].reviewId, "e0000000-0000-4000-8000-0000000000aa");
        assert.equal(model.addRating.mock.callCount(), 0);
    });

    it(`answers 503 after ${MAX_SENDS} inserts in doubt, and writes nothing else`, async () => {
        const { model, events, service } = setup();
        model.insertTripReview.mock.mockImplementation(async () => {
            throw timeout();
        });

        await assert.rejects(service.create(ask(DRIVER, ALICE)), { status: 503 });
        assert.equal(model.insertTripReview.mock.callCount(), MAX_SENDS);
        assert.equal(model.writeUserReview.mock.callCount(), 0);
        assert.equal(model.addRating.mock.callCount(), 0);
        assert.equal(events.publish.mock.callCount(), 0);
    });

    it("lets a certain insert failure through unchanged", async () => {
        const { model, service } = setup();
        model.insertTripReview.mock.mockImplementationOnce(async () => {
            throw new Error("bad query");
        });

        await assert.rejects(service.create(ask(DRIVER, ALICE)), { message: "bad query" });
        assert.equal(model.insertTripReview.mock.callCount(), 1);
    });

    it("answers 503 when the copy per user fails on an outage", async (t) => {
        t.mock.method(console, "error", () => {});
        const { model, service } = setup();
        model.writeUserReview.mock.mockImplementationOnce(async () => {
            throw new cassandra.errors.NoHostAvailableError({});
        });

        await assert.rejects(service.create(ask(DRIVER, ALICE)), { status: 503 });
        assert.equal(model.addRating.mock.callCount(), 0);
    });

    for (const [label, failure] of [
        ["in doubt", timeout],
        ["certain", () => new Error("counter refused")],
    ]) {
        it(`answers 201 without event when the counter update fails (${label}), never sent again`, async (t) => {
            const log = t.mock.method(console, "error", () => {});
            const { model, events, service } = setup();
            model.addRating.mock.mockImplementation(async () => {
                throw failure();
            });

            const review = await service.create(ask(ALICE, DRIVER, 3));

            assert.equal(review.id, "e0000000-0000-4000-8000-000000000001");
            assert.equal(model.addRating.mock.callCount(), 1);
            assert.equal(model.findRating.mock.callCount(), 0);
            assert.equal(events.publish.mock.callCount(), 0);
            const message = log.mock.calls[0].arguments[0];
            for (const part of [review.id, DRIVER, "as driver", "rating 3", "reviews_by_user"]) {
                assert.ok(message.includes(part), message);
            }
        });
    }

    it("answers 201 without event when the rating cannot be read", async (t) => {
        const log = t.mock.method(console, "error", () => {});
        const { model, events, service } = setup();
        model.findRating.mock.mockImplementationOnce(async () => {
            throw timeout();
        });

        const review = await service.create(ask(ALICE, DRIVER));

        assert.equal(review.authorRole, "passenger");
        assert.equal(events.publish.mock.callCount(), 0);
        assert.equal(log.mock.callCount(), 1);
    });

    it("answers 201 when Redis fails to publish", async (t) => {
        t.mock.method(console, "error", () => {});
        const { events, service } = setup();
        events.publish.mock.mockImplementationOnce(async () => {
            throw new Error("Redis down");
        });

        const review = await service.create(ask(ALICE, DRIVER));

        assert.equal(review.authorRole, "passenger");
        assert.equal(events.publish.mock.callCount(), 1);
    });

    it("answers 503 when Cassandra is down", async (t) => {
        t.mock.method(console, "error", () => {});
        const { trips, service } = setup();
        trips.findById.mock.mockImplementationOnce(async () => {
            throw new cassandra.errors.NoHostAvailableError({});
        });

        await assert.rejects(service.create(ask(DRIVER, ALICE)), { status: 503, code: "SERVICE_UNAVAILABLE" });
    });
});

describe("reviewService.getRating (Q19)", () => {
    it("returns a null average for a user without rating", async () => {
        const { service } = setup();

        assert.deepEqual(await service.getRating({ userId: ALICE }), {
            userId: ALICE,
            role: "driver",
            average: null,
            count: 0,
        });
    });

    it("rounds the average to 2 decimals and lowercases the id", async () => {
        const { db, service } = setup();
        db.ratings.set(as(ALICE, "driver"), { sum: 14, count: 3 });

        assert.deepEqual(await service.getRating({ userId: ALICE.toUpperCase() }), {
            userId: ALICE,
            role: "driver",
            average: 4.67,
            count: 3,
        });
    });

    it("reads the passenger rating on request, apart from the driver rating", async () => {
        const { db, service } = setup();
        db.ratings.set(as(ALICE, "driver"), { sum: 14, count: 3 });
        db.ratings.set(as(ALICE, "passenger"), { sum: 2, count: 1 });

        assert.deepEqual(await service.getRating({ userId: ALICE, role: "passenger" }), {
            userId: ALICE,
            role: "passenger",
            average: 2,
            count: 1,
        });
    });

    it("answers 404 USER_NOT_FOUND for an unknown user", async () => {
        const { model, service } = setup();

        await assert.rejects(service.getRating({ userId: GHOST }), { status: 404, code: "USER_NOT_FOUND" });
        assert.equal(model.findRating.mock.callCount(), 0);
    });

    it("answers 503 when Cassandra is down", async (t) => {
        t.mock.method(console, "error", () => {});
        const { model, service } = setup();
        model.findRating.mock.mockImplementationOnce(async () => {
            throw new cassandra.errors.NoHostAvailableError({});
        });

        await assert.rejects(service.getRating({ userId: ALICE }), { status: 503 });
    });
});

describe("reviewService.listByUser (Q18)", () => {
    it("returns an empty page with a null cursor", async () => {
        const { model, service } = setup();
        model.findByUser.mock.mockImplementationOnce(async () => ({ items: [], nextCursor: "ignored" }));

        assert.deepEqual(await service.listByUser({ userId: ALICE }), {
            items: [],
            pagination: { limit: 20, nextCursor: null },
        });
    });

    it("passes the page through and gives the dates in ISO 8601", async () => {
        const { model, service } = setup();
        const item = {
            id: "e0000000-0000-4000-8000-000000000001",
            tripId: TRIP,
            authorId: DRIVER,
            authorRole: "driver",
            rating: 5,
            comment: null,
            createdAt: NOW,
        };
        model.findByUser.mock.mockImplementationOnce(async () => ({ items: [item], nextCursor: "abc" }));

        const page = await service.listByUser({ userId: ALICE.toUpperCase(), limit: 5, cursor: "xyz" });

        assert.deepEqual(page, {
            items: [{ ...item, createdAt: "2026-12-18T17:30:00.000Z" }],
            pagination: { limit: 5, nextCursor: "abc" },
        });
        assert.deepEqual(model.findByUser.mock.calls[0].arguments, [ALICE, { limit: 5, cursor: "xyz" }]);
    });

    it("answers 404 USER_NOT_FOUND for an unknown user", async () => {
        const { model, service } = setup();

        await assert.rejects(service.listByUser({ userId: GHOST }), { status: 404, code: "USER_NOT_FOUND" });
        assert.equal(model.findByUser.mock.callCount(), 0);
    });
});

describe("average", () => {
    it("is null without rating and rounded to 2 decimals otherwise", () => {
        assert.equal(average(0, 0), null);
        assert.equal(average(14, 3), 4.67);
        assert.equal(average(8, 2), 4);
    });
});

describe("reviewService: read consistency", () => {
    it("reads the rating back at LOCAL_QUORUM for the event, at LOCAL_ONE for GET /users/:id/rating", async () => {
        const { model, service } = setup();
        await service.create(ask(ALICE, DRIVER));
        await service.getRating({ userId: DRIVER });

        assert.deepEqual(
            model.findRating.mock.calls.map((c) => c.arguments.slice(1)),
            [["driver", { quorum: true }], ["driver"]],
        );
    });
});
