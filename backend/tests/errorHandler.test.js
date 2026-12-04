import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { AppError, ErrorCodes } from "../utils/AppError.js";
import { errorHandler, notFoundHandler } from "../middlewares/errorHandler.js";

describe("AppError", () => {
    it("creates an error with status, code, message and optional details", () => {
        const err = new AppError(404, "TRIP_NOT_FOUND", "Trip not found");
        assert.equal(err.name, "AppError");
        assert.equal(err.status, 404);
        assert.equal(err.code, "TRIP_NOT_FOUND");
        assert.equal(err.message, "Trip not found");
        assert.equal("details" in err, false);

        const detailed = AppError.validation("Invalid payload", [{ field: "price", message: "Must be positive" }]);
        assert.equal(detailed.status, 400);
        assert.equal(detailed.code, ErrorCodes.VALIDATION_ERROR);
        assert.deepEqual(detailed.details, [{ field: "price", message: "Must be positive" }]);
    });

    it("provides static factory helpers for standard HTTP errors", () => {
        assert.equal(AppError.badRequest().status, 400);
        assert.equal(AppError.badRequest().code, ErrorCodes.BAD_REQUEST);

        assert.equal(AppError.unauthorized().status, 401);
        assert.equal(AppError.unauthorized().code, ErrorCodes.UNAUTHORIZED);

        assert.equal(AppError.forbidden().status, 403);
        assert.equal(AppError.forbidden().code, ErrorCodes.FORBIDDEN);

        assert.equal(AppError.notFound().status, 404);
        assert.equal(AppError.notFound().code, ErrorCodes.NOT_FOUND);

        assert.equal(AppError.conflict().status, 409);
        assert.equal(AppError.conflict().code, ErrorCodes.CONFLICT);

        assert.equal(AppError.tooManyRequests().status, 429);
        assert.equal(AppError.tooManyRequests().code, ErrorCodes.TOO_MANY_REQUESTS);

        assert.equal(AppError.serviceUnavailable().status, 503);
        assert.equal(AppError.serviceUnavailable().code, ErrorCodes.SERVICE_UNAVAILABLE);
    });
});

describe("errorHandler", () => {
    let server;
    let baseUrl;

    before(async () => {
        const testApp = express();
        testApp.use(express.json({ limit: "100b" }));

        testApp.get("/app-error", () => {
            throw AppError.conflict("No seats available", "NO_SEATS_LEFT");
        });

        testApp.get("/validation-error", () => {
            throw AppError.validation("Invalid input", [{ field: "email", message: "Invalid format" }]);
        });

        testApp.get("/async-error", async () => {
            throw AppError.forbidden("Driver role required");
        });

        testApp.get("/unexpected-error", () => {
            throw new Error("Sensitive database connection string");
        });

        testApp.post("/echo", (req, res) => {
            res.json(req.body);
        });

        testApp.use(notFoundHandler);
        testApp.use(errorHandler);

        server = testApp.listen(0);
        await new Promise((resolve) => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(() => server.close());

    it("formats AppError without details when omitted", async () => {
        const res = await fetch(`${baseUrl}/app-error`);
        assert.equal(res.status, 409);
        assert.deepEqual(await res.json(), {
            error: { code: "NO_SEATS_LEFT", message: "No seats available" },
        });
    });

    it("includes details when provided on AppError", async () => {
        const res = await fetch(`${baseUrl}/validation-error`);
        assert.equal(res.status, 400);
        assert.deepEqual(await res.json(), {
            error: {
                code: "VALIDATION_ERROR",
                message: "Invalid input",
                details: [{ field: "email", message: "Invalid format" }],
            },
        });
    });

    it("handles async route errors in the common format", async () => {
        const res = await fetch(`${baseUrl}/async-error`);
        assert.equal(res.status, 403);
        assert.deepEqual(await res.json(), {
            error: { code: "FORBIDDEN", message: "Driver role required" },
        });
    });

    it("formats payload too large errors as 413 PAYLOAD_TOO_LARGE", async () => {
        const res = await fetch(`${baseUrl}/echo`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ data: "x".repeat(200) }),
        });
        assert.equal(res.status, 413);
        assert.deepEqual(await res.json(), {
            error: { code: "PAYLOAD_TOO_LARGE", message: "Request body is too large" },
        });
    });

    it("formats unexpected errors as 500 INTERNAL_ERROR without leaking details", async () => {
        const originalError = console.error;
        console.error = () => {};
        try {
            const res = await fetch(`${baseUrl}/unexpected-error`);
            assert.equal(res.status, 500);
            assert.deepEqual(await res.json(), {
                error: { code: "INTERNAL_ERROR", message: "Internal server error" },
            });
        } finally {
            console.error = originalError;
        }
    });

    it("formats unmatched routes via notFoundHandler", async () => {
        const res = await fetch(`${baseUrl}/does-not-exist`);
        assert.equal(res.status, 404);
        assert.deepEqual(await res.json(), {
            error: { code: "NOT_FOUND", message: "Route not found" },
        });
    });
});
