import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { tripModel } from "../models/trip.model.js";
import { tokenService } from "../services/token.service.js";
import { tripService } from "../services/trip.service.js";

const TRIP_ID = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const DRIVER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** The real app: real middleware chains and route order, with the token check and the layers below replaced. */
describe("trip routes that change or list trips", () => {
    let server;
    let baseUrl;

    before(async () => {
        const { app } = await import("../app.js");
        server = app.listen(0);
        await new Promise((resolve) => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(() => server.close());

    /**
     * Logs in on a trip owned by DRIVER_ID (or missing). Call it once per test (a method mocked twice is not restored)
     * and change `user` to log in as someone else. Returns the mocks of the service.
     */
    function setup(t, { trip = { id: TRIP_ID, driverId: DRIVER_ID }, ...as } = {}) {
        const user = { sub: DRIVER_ID, role: "conducteur", ...as };
        t.mock.method(tokenService, "verify", async () => ({ ...user, jti: "j1", exp: 0 }));
        t.mock.method(tripModel, "findById", async () => trip);
        return {
            user,
            update: t.mock.method(tripService, "update", async (id, changes) => ({ id, ...changes })),
            remove: t.mock.method(tripService, "remove", async () => {}),
            listByDriver: t.mock.method(tripService, "listByDriver", async ({ limit }) => ({
                items: [],
                pagination: { limit, nextCursor: null },
            })),
        };
    }

    const send = (method, path, body) =>
        fetch(`${baseUrl}/api${path}`, {
            method,
            headers: { "Content-Type": "application/json", Authorization: "Bearer token" },
            body: body && JSON.stringify(body),
        });
    const codeOf = async (res) => (await res.json()).error.code;

    for (const [method, path] of [
        ["PUT", `/trips/${TRIP_ID}`],
        ["DELETE", `/trips/${TRIP_ID}`],
        ["GET", "/users/me/trips"],
    ]) {
        it(`answers 401 without a token on ${method} ${path.replace(TRIP_ID, ":id")}`, async () => {
            assert.equal((await fetch(`${baseUrl}/api${path}`, { method })).status, 401);
        });

        it(`answers 403 to a passenger on ${method} ${path.replace(TRIP_ID, ":id")}`, async (t) => {
            setup(t, { role: "passager" });
            assert.equal((await send(method, path, method === "PUT" ? { price: 5 } : undefined)).status, 403);
        });
    }

    describe("PUT /api/trips/:id", () => {
        it("answers 200 with the updated trip to its driver, whatever the case of the id", async (t) => {
            const { update } = setup(t);
            const res = await send("PUT", `/trips/${TRIP_ID.toUpperCase()}`, { price: 5, driverId: OTHER_ID });
            assert.equal(res.status, 200);
            assert.equal((await res.json()).price, 5);
            assert.deepEqual(update.mock.calls[0].arguments[1], { price: 5 });
        });

        it("answers 403 to another driver and to an admin", async (t) => {
            const { update, user } = setup(t, { sub: OTHER_ID });
            assert.equal((await send("PUT", `/trips/${TRIP_ID}`, { price: 5 })).status, 403);
            user.role = "admin";
            assert.equal((await send("PUT", `/trips/${TRIP_ID}`, { price: 5 })).status, 403);
            assert.equal(update.mock.callCount(), 0);
        });

        it("answers 404 TRIP_NOT_FOUND for an unknown trip", async (t) => {
            setup(t, { trip: null });
            const res = await send("PUT", `/trips/${TRIP_ID}`, { price: 5 });
            assert.equal(res.status, 404);
            assert.equal(await codeOf(res), "TRIP_NOT_FOUND");
        });

        it("answers 400 for a bad id, an empty body or a bad value", async (t) => {
            setup(t);
            assert.equal((await send("PUT", "/trips/not-a-uuid", { price: 5 })).status, 400);
            assert.equal((await send("PUT", `/trips/${TRIP_ID}`, {})).status, 400);
            assert.equal((await send("PUT", `/trips/${TRIP_ID}`, { status: "deleted" })).status, 400);
        });
    });

    describe("DELETE /api/trips/:id", () => {
        it("answers 204 without a body to the driver of the trip, and to an admin", async (t) => {
            const { remove, user } = setup(t);
            for (const as of [{}, { role: "admin", sub: OTHER_ID }]) {
                Object.assign(user, as);
                const res = await send("DELETE", `/trips/${TRIP_ID}`);
                assert.equal(res.status, 204);
                assert.equal(await res.text(), "");
                assert.deepEqual(remove.mock.calls.at(-1).arguments, [TRIP_ID]);
            }
            assert.equal(remove.mock.callCount(), 2);
        });

        it("answers 403 to another driver", async (t) => {
            const { remove } = setup(t, { sub: OTHER_ID });
            assert.equal((await send("DELETE", `/trips/${TRIP_ID}`)).status, 403);
            assert.equal(remove.mock.callCount(), 0);
        });

        it("answers 404 TRIP_NOT_FOUND for an unknown trip, to its driver and to an admin", async (t) => {
            // The real service: an admin skips isOwner, so its own read answers
            const user = { sub: DRIVER_ID, role: "conducteur", jti: "j1", exp: 0 };
            t.mock.method(tokenService, "verify", async () => user);
            t.mock.method(tripModel, "findById", async () => null);
            t.mock.method(tripModel, "findStored", async () => null);
            assert.equal(await codeOf(await send("DELETE", `/trips/${TRIP_ID}`)), "TRIP_NOT_FOUND");
            Object.assign(user, { sub: OTHER_ID, role: "admin" });
            const res = await send("DELETE", `/trips/${TRIP_ID}`);
            assert.equal(res.status, 404);
            assert.equal(await codeOf(res), "TRIP_NOT_FOUND");
        });

        it("answers 400 for a bad id", async (t) => {
            setup(t, { role: "admin" });
            assert.equal((await send("DELETE", "/trips/not-a-uuid")).status, 400);
        });
    });

    describe("GET /api/users/me/trips", () => {
        it("answers the page of the driver of the token", async (t) => {
            const { listByDriver } = setup(t);
            const res = await send("GET", "/users/me/trips?limit=5&cursor=00ab");
            assert.equal(res.status, 200);
            assert.deepEqual(await res.json(), { items: [], pagination: { limit: 5, nextCursor: null } });
            assert.deepEqual(listByDriver.mock.calls[0].arguments, [{ driverId: DRIVER_ID, limit: 5, cursor: "00ab" }]);
        });

        it("answers 403 to an admin and 400 for a bad page", async (t) => {
            const { user } = setup(t, { role: "admin" });
            assert.equal((await send("GET", "/users/me/trips")).status, 403);
            user.role = "conducteur";
            assert.equal((await send("GET", "/users/me/trips?limit=0")).status, 400);
        });
    });
});
