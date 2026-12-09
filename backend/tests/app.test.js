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

    describe("trips", () => {
        const publish = (headers = {}) =>
            fetch(`${baseUrl}/api/trips`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: "Bearer token", ...headers },
                body: "{}",
            });

        /** Replaces the token check (it needs Redis) by a token of the given role. */
        async function loggedInAs(t, role) {
            const { tokenService } = await import("../services/token.service.js");
            t.mock.method(tokenService, "verify", async () => ({ sub: "u1", role, jti: "j1", exp: 0 }));
        }

        it("refuses to publish without a token (401)", async () => {
            const res = await fetch(`${baseUrl}/api/trips`, { method: "POST" });
            assert.equal(res.status, 401);
        });

        it("refuses to publish as a passenger or an admin (403)", async (t) => {
            await loggedInAs(t, "passager");
            assert.equal((await publish()).status, 403);
            await loggedInAs(t, "admin");
            assert.equal((await publish()).status, 403);
        });

        it("lets a driver through to the validation (400 for an empty body)", async (t) => {
            await loggedInAs(t, "conducteur");
            const res = await publish();
            assert.equal(res.status, 400);
            assert.equal((await res.json()).error.code, "VALIDATION_ERROR");
        });

        it("answers 400 for a trip id that is not a UUID", async () => {
            const res = await fetch(`${baseUrl}/api/trips/not-a-uuid`);
            assert.equal(res.status, 400);
        });

        it("routes /trips/search to the search, not to the detail of a trip called search", async () => {
            const res = await fetch(`${baseUrl}/api/trips/search`);
            assert.equal(res.status, 400);
            const fields = (await res.json()).error.details.map((d) => d.field);
            assert.deepEqual(fields, ["from", "to", "date"]);
        });

        describe("positions", () => {
            const TRIP_ID = "11111111-1111-4111-8111-111111111111";
            const positions = `/api/trips/${TRIP_ID}/positions`;

            for (const [method, path] of [
                ["POST", positions],
                ["GET", positions],
                ["GET", `${positions}/current`],
                ["GET", `${positions}/stream`],
            ]) {
                it(`answers 401 without a token on ${method} ${path.replace(TRIP_ID, ":id")}`, async () => {
                    const res = await fetch(`${baseUrl}${path}`, { method });
                    assert.equal(res.status, 401);
                });
            }

            it("refuses to record a position as a passenger (403), before reading the trip", async (t) => {
                await loggedInAs(t, "passager");
                const res = await fetch(`${baseUrl}${positions}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: "Bearer token" },
                    body: JSON.stringify({ lat: 45.8, lon: 1.26 }),
                });
                assert.equal(res.status, 403);
            });

            it("answers 400 for a trip id that is not a UUID, before reading the trip", async (t) => {
                await loggedInAs(t, "passager");
                const res = await fetch(`${baseUrl}/api/trips/not-a-uuid/positions/current`, {
                    headers: { Authorization: "Bearer token" },
                });
                assert.equal(res.status, 400);
            });
        });
    });
});
