import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createBookingController } from "../../controllers/booking.controller.js";
import { errorHandler } from "../../middlewares/errorHandler.js";
import { createBookingRoutes } from "../../routes/booking.routes.js";
import { AppError } from "../../utils/AppError.js";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "33333333-3333-4333-8333-333333333333";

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
            async reserve({ tripId, userId, seats }) {
                return {
                    id: "44444444-4444-4444-8444-444444444444",
                    tripId,
                    userId,
                    seats,
                    status: "confirmed",
                    createdAt: "2026-12-09T14:00:00.000Z",
                };
            },
        };

        const testApp = express();
        testApp.use(express.json());
        testApp.use(
            "/api/trips",
            createBookingRoutes({
                controller: createBookingController(fakeService),
                auth: fakeAuth,
            }),
        );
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
});
