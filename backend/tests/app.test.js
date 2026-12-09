import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

const FRONT_ORIGIN = "http://localhost:5173";

describe("app", () => {
    let server;
    let baseUrl;

    before(async () => {
        process.env.CORS_ORIGIN = FRONT_ORIGIN; // read when app.js loads, hence the dynamic import
        const { app } = await import("../app.js");
        server = app.listen(0);
        await new Promise((resolve) => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(() => server.close());

    it("answers 404 in the error format for an unknown route", async () => {
        const res = await fetch(`${baseUrl}/api/unknown`);
        assert.equal(res.status, 404);
        assert.deepEqual(await res.json(), { error: { code: "NOT_FOUND", message: "Route not found" } });
    });

    it("answers 200 on /api/health, even with every database down", async (t) => {
        t.mock.method(console, "error", () => {});
        const res = await fetch(`${baseUrl}/api/health`);
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), {
            status: "ok",
            services: { cassandra: "down", redis: "down", mongodb: "down" },
        });
    });

    it("answers 400 for a malformed JSON body", async () => {
        const res = await fetch(`${baseUrl}/api/unknown`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{bad",
        });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).error.code, "BAD_REQUEST");
    });

    it("does not expose the X-Powered-By header", async () => {
        const res = await fetch(`${baseUrl}/api/unknown`);
        assert.equal(res.headers.get("x-powered-by"), null);
    });

    it("allows CORS from the front origin only", async () => {
        const front = await fetch(`${baseUrl}/api/unknown`, { headers: { Origin: FRONT_ORIGIN } });
        assert.equal(front.headers.get("access-control-allow-origin"), FRONT_ORIGIN);

        const other = await fetch(`${baseUrl}/api/unknown`, { headers: { Origin: "http://evil.example" } });
        assert.notEqual(other.headers.get("access-control-allow-origin"), "http://evil.example");
    });

    it("answers the CORS preflight with 204", async () => {
        const res = await fetch(`${baseUrl}/api/trips`, {
            method: "OPTIONS",
            headers: { Origin: FRONT_ORIGIN, "Access-Control-Request-Method": "POST" },
        });
        assert.equal(res.status, 204);
    });

    it("allows credentials for the front origin, as fetch with credentials: include requires", async () => {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
            method: "OPTIONS",
            headers: { Origin: FRONT_ORIGIN, "Access-Control-Request-Method": "POST" },
        });
        assert.equal(res.headers.get("access-control-allow-credentials"), "true");
        assert.equal(res.headers.get("access-control-allow-origin"), FRONT_ORIGIN);
    });
});
