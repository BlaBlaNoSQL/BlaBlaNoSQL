import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createReviewController } from "../../controllers/review.controller.js";
import { errorHandler } from "../../middlewares/errorHandler.js";
import { createTripReviewRoutes, createUserReviewRoutes } from "../../routes/review.routes.js";
import { AppError } from "../../utils/AppError.js";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const DRIVER_ID = "22222222-2222-4222-8222-222222222222";
const PASSENGER_ID = "33333333-3333-4333-8333-333333333333";

describe("review routes", () => {
    let server;
    let baseUrl;

    before(async () => {
        const fakeAuth = (req, res, next) => {
            if (!req.headers.authorization) throw AppError.unauthorized();
            req.user = { sub: PASSENGER_ID, role: "passager", jti: "jti-1" };
            next();
        };

        const fakeService = {
            async create({ tripId, authorId, targetUserId, rating, comment }) {
                return {
                    id: "66666666-6666-4666-8666-666666666666",
                    tripId,
                    authorId,
                    targetUserId,
                    authorRole: "passager",
                    rating,
                    comment,
                    createdAt: "2026-12-09T18:00:00.000Z",
                };
            },
            async listByUser({ userId, limit, cursor }) {
                return {
                    items: [{ id: "66666666-6666-4666-8666-666666666666", targetUserId: userId, rating: 5 }],
                    pagination: { limit, nextCursor: cursor ?? null },
                };
            },
            async getRating({ userId, role = "driver" }) {
                return { userId, role, average: 4.5, count: 2 };
            },
        };

        const controller = createReviewController(fakeService);
        const testApp = express();
        testApp.use(express.json());
        testApp.use("/api/trips", createTripReviewRoutes({ controller, auth: fakeAuth }));
        testApp.use("/api/users", createUserReviewRoutes({ controller }));
        testApp.use(errorHandler);

        server = testApp.listen(0);
        await new Promise((resolve) => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(() => server.close());

    it("POST /api/trips/:id/reviews returns 401 when unauthenticated", async () => {
        const res = await fetch(`${baseUrl}/api/trips/${TRIP_ID}/reviews`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetUserId: DRIVER_ID, rating: 5 }),
        });
        assert.equal(res.status, 401);
        assert.equal((await res.json()).error.code, "UNAUTHORIZED");
    });

    it("POST /api/trips/:id/reviews returns 201 for an authenticated participant", async () => {
        const res = await fetch(`${baseUrl}/api/trips/${TRIP_ID}/reviews`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer fake" },
            body: JSON.stringify({ targetUserId: DRIVER_ID, rating: 5, comment: "Super" }),
        });
        assert.equal(res.status, 201);
        assert.deepEqual(await res.json(), {
            id: "66666666-6666-4666-8666-666666666666",
            tripId: TRIP_ID,
            authorId: PASSENGER_ID,
            targetUserId: DRIVER_ID,
            authorRole: "passager",
            rating: 5,
            comment: "Super",
            createdAt: "2026-12-09T18:00:00.000Z",
        });
    });

    it("POST /api/trips/:id/reviews returns 400 on invalid payload", async () => {
        const res = await fetch(`${baseUrl}/api/trips/${TRIP_ID}/reviews`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer fake" },
            body: JSON.stringify({ targetUserId: "bad", rating: 9 }),
        });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).error.code, "VALIDATION_ERROR");
    });

    it("GET /api/users/:id/reviews is public and returns paginated reviews", async () => {
        const res = await fetch(`${baseUrl}/api/users/${DRIVER_ID}/reviews?limit=10&cursor=00ab`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.items.length, 1);
        assert.deepEqual(body.pagination, { limit: 10, nextCursor: "00ab" });
    });

    it("GET /api/users/:id/rating is public and validates UUID", async () => {
        const ok = await fetch(`${baseUrl}/api/users/${DRIVER_ID}/rating`);
        assert.equal(ok.status, 200);
        assert.deepEqual(await ok.json(), { userId: DRIVER_ID, role: "driver", average: 4.5, count: 2 });

        const passenger = await fetch(`${baseUrl}/api/users/${DRIVER_ID}/rating?role=passenger`);
        assert.equal((await passenger.json()).role, "passenger");

        const badRole = await fetch(`${baseUrl}/api/users/${DRIVER_ID}/rating?role=admin`);
        assert.equal(badRole.status, 400);

        const bad = await fetch(`${baseUrl}/api/users/bad-id/rating`);
        assert.equal(bad.status, 400);
        assert.equal((await bad.json()).error.code, "VALIDATION_ERROR");
    });
});
