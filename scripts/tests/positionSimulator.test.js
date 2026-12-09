import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { ApiError, createApiClient, DEFAULTS, interpolate, parseArgs, simulateTrip } from "../lib/positionSimulator.js";

const TRIP_ID = "d1000000-0000-4000-8000-000000000001";
const LIMOGES = { city: "Limoges", lat: 45.8336, lon: 1.2611 };
const BORDEAUX = { city: "Bordeaux", lat: 44.8378, lon: -0.5792 };

describe("parseArgs", () => {
    it("reads the trip and keeps the defaults", () => {
        assert.deepEqual(parseArgs(["--trip", TRIP_ID]), { ...DEFAULTS, trip: TRIP_ID });
    });

    it("reads every option", () => {
        const argv = ["--trip", TRIP_ID, "--interval", "0.5", "--points", "10", "--speed", "110"];
        assert.deepEqual(parseArgs(argv), { trip: TRIP_ID, interval: 0.5, points: 10, speed: 110 });
    });

    for (const [label, argv, message] of [
        ["no trip", [], /--trip/],
        ["a trip that is not a UUID", ["--trip", "1"], /--trip/],
        ["a missing value", ["--trip"], /Missing value/],
        ["an unknown option", ["--trip", TRIP_ID, "--fast", "1"], /Unknown option --fast/],
        ["an interval of 0", ["--trip", TRIP_ID, "--interval", "0"], /--interval/],
        ["a single point", ["--trip", TRIP_ID, "--points", "1"], /--points/],
        ["a decimal number of points", ["--trip", TRIP_ID, "--points", "2.5"], /--points/],
        ["a speed above the API bound", ["--trip", TRIP_ID, "--speed", "301"], /--speed/],
    ]) {
        it(`refuses ${label}`, () => {
            assert.throws(() => parseArgs(argv), message);
        });
    }
});

describe("interpolate", () => {
    it("goes from the departure to the arrival, both included, evenly spaced", () => {
        const points = interpolate(LIMOGES, BORDEAUX, 3);
        assert.deepEqual(points[0], { lat: LIMOGES.lat, lon: LIMOGES.lon });
        assert.deepEqual(points[2], { lat: BORDEAUX.lat, lon: BORDEAUX.lon });
        assert.deepEqual(points[1], { lat: 45.3357, lon: 0.34095 });
    });
});

/** Fake fetch answering each call with the next response `{ status, body }`, and recording the requests. */
function fakeFetch(...responses) {
    const queue = [...responses];
    return mock.fn(async () => {
        const next = queue.shift();
        if (next instanceof Error) throw next;
        return { ok: next.status < 400, status: next.status, json: async () => next.body };
    });
}

describe("createApiClient", () => {
    it("logs in, reads a trip and sends a position with the token", async () => {
        const fetchFn = fakeFetch(
            { status: 200, body: { accessToken: "t1" } },
            { status: 200, body: { id: TRIP_ID } },
            { status: 201, body: { progress: 0 } },
        );
        const api = createApiClient("http://api.test/api", fetchFn);

        assert.equal(await api.login("d@example.test", "pw"), "t1");
        await api.getTrip(TRIP_ID);
        await api.sendPosition("t1", TRIP_ID, { lat: 1, lon: 2 });

        const [login, trip, position] = fetchFn.mock.calls.map((c) => c.arguments);
        assert.equal(login[0], "http://api.test/api/auth/login");
        assert.deepEqual(JSON.parse(login[1].body), { email: "d@example.test", password: "pw" });
        assert.equal(trip[0], `http://api.test/api/trips/${TRIP_ID}`);
        assert.equal(trip[1].headers.Authorization, undefined);
        assert.equal(position[0], `http://api.test/api/trips/${TRIP_ID}/positions`);
        assert.equal(position[1].method, "POST");
        assert.equal(position[1].headers.Authorization, "Bearer t1");
    });

    it("turns an error answer into an ApiError with its status and code", async () => {
        const api = createApiClient("http://api.test/api", fakeFetch({ status: 403, body: { error: { code: "FORBIDDEN" } } }));
        await assert.rejects(
            api.getTrip(TRIP_ID),
            (err) => err instanceof ApiError && err.status === 403 && err.code === "FORBIDDEN",
        );
    });
});

describe("simulateTrip", () => {
    const OPTIONS = { trip: TRIP_ID, interval: 2, points: 3, speed: 90 };
    const NOW = new Date("2026-12-18T10:00:00.000Z");

    /** Fake API; sendPosition answers with `answers` in turn (an Error is thrown), then succeeds. */
    function setup(...answers) {
        const queue = [...answers];
        const api = {
            login: mock.fn(async () => `token${api.login.mock.callCount()}`),
            getTrip: mock.fn(async () => ({ origin: LIMOGES, destination: BORDEAUX })),
            sendPosition: mock.fn(async () => {
                const next = queue.shift();
                if (next instanceof Error) throw next;
                return { progress: 0.5 };
            }),
        };
        const deps = {
            api,
            account: { email: "d@example.test", password: "pw" },
            wait: mock.fn(async () => {}),
            now: () => NOW,
            log: () => {},
        };
        return { api, deps };
    }

    it("sends every point with the driver's token, the speed, 0 at the arrival, and waits between them", async () => {
        const { api, deps } = setup();
        assert.deepEqual(await simulateTrip(deps, OPTIONS), { sent: 3, skipped: 0 });

        const sent = api.sendPosition.mock.calls.map((c) => c.arguments);
        assert.deepEqual(
            sent.map(([token, tripId]) => [token, tripId]),
            Array(3).fill(["token0", TRIP_ID]),
        );
        assert.deepEqual(sent[0][2], { lat: LIMOGES.lat, lon: LIMOGES.lon, speed: 90, ts: NOW.toISOString() });
        assert.deepEqual(sent[2][2], { lat: BORDEAUX.lat, lon: BORDEAUX.lon, speed: 0, ts: NOW.toISOString() });
        assert.deepEqual(
            deps.wait.mock.calls.map((c) => c.arguments[0]),
            [2000, 2000],
        );
    });

    it("logs in again once on a 401 (expired token) and sends the point again", async () => {
        const { api, deps } = setup(new ApiError(401, "UNAUTHORIZED"));
        assert.deepEqual(await simulateTrip(deps, OPTIONS), { sent: 3, skipped: 0 });
        assert.equal(api.login.mock.callCount(), 2);
        assert.equal(api.sendPosition.mock.calls[1].arguments[0], "token1");
    });

    it("skips a point on a 503 or a network error and goes on", async () => {
        const { deps } = setup(new ApiError(503, "SERVICE_UNAVAILABLE"), new TypeError("fetch failed"));
        assert.deepEqual(await simulateTrip(deps, OPTIONS), { sent: 1, skipped: 2 });
    });

    it("stops on a 403: the account is not the driver of the trip", async () => {
        const { api, deps } = setup(new ApiError(403, "FORBIDDEN"));
        await assert.rejects(simulateTrip(deps, OPTIONS), (err) => err.status === 403);
        assert.equal(api.sendPosition.mock.callCount(), 1);
    });

    it("stops after the current point once aborted (Ctrl+C)", async () => {
        const { api, deps } = setup();
        const signal = { aborted: false };
        deps.wait.mock.mockImplementation(async () => (signal.aborted = true));
        assert.deepEqual(await simulateTrip({ ...deps, signal }, OPTIONS), { sent: 1, skipped: 0 });
        assert.equal(api.sendPosition.mock.callCount(), 1);
    });
});
