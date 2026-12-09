import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createBookingController } from "../../controllers/booking.controller.js";
import { errorHandler } from "../../middlewares/errorHandler.js";
import { createBookingByIdRoutes, createBookingRoutes, createUserBookingRoutes } from "../../routes/booking.routes.js";
import { AppError } from "../../utils/AppError.js";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const BOOKING_ID = "44444444-4444-4444-8444-444444444444";
const OTHERS_BOOKING = "55555555-5555-4555-8555-555555555555";
const cancelled = [];

describe("POST /api/trips/:id/bookings", () => {
    let server;
    let baseUrl;
    let currentRole = "passager";

    before(async () => {
        const fakeAuth = (req, res, next) => {
            if (!req.headers.authorization) throw AppError.unauthorized();
            req.user = { sub: USER_ID, role: currentRole, jti: "jti-1" };
            next();
        };

        const fakeService = {
            async book({ tripId, userId, seats }) {
                return {
                    id: "44444444-4444-4444-8444-444444444444",
                    tripId,
                    userId,
                    seats,
                    status: "confirmed",
                    createdAt: "2026-12-09T14:00:00.000Z",
                };
            },
            async cancel({ bookingId, userId }) {
                cancelled.push({ bookingId, userId });
                if (bookingId === OTHERS_BOOKING) throw AppError.forbidden("This booking is not yours");
            },
            async listByUser({ userId, limit, cursor }) {
                return {
                    items: [
                        {
                            id: "44444444-4444-4444-8444-444444444444",
                            tripId: TRIP_ID,
                            userId,
                            seats: 1,
                            status: "confirmed",
                            createdAt: "2026-12-09T14:00:00.000Z",
                            trip: null,
                        },
                    ],
                    pagination: { limit, nextCursor: cursor ?? null },
                };
            },
        };

        const controller = createBookingController(fakeService);
        const testApp = express();
        testApp.use(express.json());
        testApp.use("/api/trips", createBookingRoutes({ controller, auth: fakeAuth }));
        testApp.use("/api/users", createUserBookingRoutes({ controller, auth: fakeAuth }));
        testApp.use("/api/bookings", createBookingByIdRoutes({ controller, auth: fakeAuth }));
        testApp.use(errorHandler);

        server = testApp.listen(0);
        await new Promise((resolve) => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(() => server.close());

    it("returns 401 when unauthenticated", async () => {
        const res = await fetch(`${baseUrl}/api/trips/${TRIP_ID}/bookings`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ seats: 1 }),
        });
        assert.equal(res.status, 401);
        assert.equal((await res.json()).error.code, "UNAUTHORIZED");
    });

    it("returns 403 when an admin attempts to book a trip", async () => {
        currentRole = "admin";
        const res = await fetch(`${baseUrl}/api/trips/${TRIP_ID}/bookings`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer fake" },
            body: JSON.stringify({ seats: 1 }),
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).error.code, "FORBIDDEN");
    });

    it("returns 201 for a passager and a conducteur", async () => {
        for (const role of ["passager", "conducteur"]) {
            currentRole = role;
            const res = await fetch(`${baseUrl}/api/trips/${TRIP_ID}/bookings`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: "Bearer fake" },
                body: JSON.stringify({ seats: 2 }),
            });
            assert.equal(res.status, 201);
            assert.deepEqual(await res.json(), {
                id: "44444444-4444-4444-8444-444444444444",
                tripId: TRIP_ID,
                userId: USER_ID,
                seats: 2,
                status: "confirmed",
                createdAt: "2026-12-09T14:00:00.000Z",
            });
        }
    });

    it("returns 400 when trip id or seats is invalid", async () => {
        currentRole = "passager";
        const res = await fetch(`${baseUrl}/api/trips/bad-id/bookings`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer fake" },
            body: JSON.stringify({ seats: 0 }),
        });
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.error.code, "VALIDATION_ERROR");
        assert.equal(body.error.details.length, 2);
    });

    it("GET /api/users/me/bookings returns 401 when unauthenticated", async () => {
        const res = await fetch(`${baseUrl}/api/users/me/bookings`);
        assert.equal(res.status, 401);
        assert.equal((await res.json()).error.code, "UNAUTHORIZED");
    });

    it("GET /api/users/me/bookings returns 200 with paginated bookings for any authenticated user", async () => {
        currentRole = "passager";
        const res = await fetch(`${baseUrl}/api/users/me/bookings?limit=5&cursor=0001ab`, {
            headers: { Authorization: "Bearer fake" },
        });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.items.length, 1);
        assert.deepEqual(body.pagination, { limit: 5, nextCursor: "0001ab" });
    });

    it("GET /api/users/me/bookings returns 400 when limit or cursor is invalid", async () => {
        currentRole = "passager";
        const res = await fetch(`${baseUrl}/api/users/me/bookings?limit=100&cursor=zzz`, {
            headers: { Authorization: "Bearer fake" },
        });
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.error.code, "VALIDATION_ERROR");
        assert.equal(body.error.details.length, 2);
    });

    it("DELETE /api/bookings/:id returns 401 when unauthenticated", async () => {
        const res = await fetch(`${baseUrl}/api/bookings/${BOOKING_ID}`, { method: "DELETE" });
        assert.equal(res.status, 401);
    });

    it("DELETE /api/bookings/:id returns 204 and cancels as the authenticated user", async () => {
        cancelled.length = 0;
        const res = await fetch(`${baseUrl}/api/bookings/${BOOKING_ID}`, {
            method: "DELETE",
            headers: { Authorization: "Bearer fake" },
        });
        assert.equal(res.status, 204);
        assert.deepEqual(cancelled, [{ bookingId: BOOKING_ID, userId: USER_ID }]);
    });

    it("DELETE /api/bookings/:id returns 400 for an invalid id, without calling the service", async () => {
        cancelled.length = 0;
        const res = await fetch(`${baseUrl}/api/bookings/not-a-uuid`, {
            method: "DELETE",
            headers: { Authorization: "Bearer fake" },
        });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).error.code, "VALIDATION_ERROR");
        assert.equal(cancelled.length, 0);
    });

    it("DELETE /api/bookings/:id returns 403 for someone else's booking", async () => {
        const res = await fetch(`${baseUrl}/api/bookings/${OTHERS_BOOKING}`, {
            method: "DELETE",
            headers: { Authorization: "Bearer fake" },
        });
        assert.equal(res.status, 403);
    });
});
