import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { MongoServerSelectionError } from "mongodb";
import {
    createTripStatsService,
    STATS_LIMIT_DEFAULT,
    STATS_LIMIT_MAX,
    STATS_PERIOD_DAYS_MAX,
} from "../../services/tripStats.service.js";

const NOW = new Date("2026-12-09T17:00:00.000Z");
const DRIVER_ID = "0b8e4f6a-3c2d-4e1f-8a7b-9c5d6e2f1a3b";
const ROUTES = [
    { originCity: "Limoges", destinationCity: "Bordeaux", tripCount: 12, avgPrice: 18.42, occupancyRate: 0.75 },
    { originCity: "Paris", destinationCity: "Lyon", tripCount: 9, avgPrice: 31, occupancyRate: 0.5 },
];
const DRIVER = { driverId: DRIVER_ID, tripCount: 4, avgPrice: 17.5, occupancyRate: 0.6, rating: 4.8, ratingCount: 37 };

function setup({ routes = ROUTES, driver = DRIVER } = {}) {
    const stats = {
        routeStats: mock.fn(async () => routes),
        driverStats: mock.fn(async () => driver),
    };
    return { stats, service: createTripStatsService({ stats, now: () => NOW }) };
}

const sent = (stats) => stats.routeStats.mock.calls[0].arguments[0];
const quiet = (t) => t.mock.method(console, "error", () => {});
const down = async () => Promise.reject(new MongoServerSelectionError("no server", {}));

describe("tripStatsService.routeStats (Q26)", () => {
    it("returns the routes of the model, over the last 365 days by default", async () => {
        const { stats, service } = setup();

        assert.deepEqual(await service.routeStats(), ROUTES);
        assert.deepEqual(sent(stats), {
            from: new Date("2025-12-09T17:00:00.000Z"),
            to: NOW,
            limit: STATS_LIMIT_DEFAULT,
        });
    });

    it("reads bare dates as Paris days, to included", async () => {
        const { stats, service } = setup();

        await service.routeStats({ from: "2026-12-01", to: "2026-12-31" });

        const { from, to } = sent(stats);
        assert.equal(from.toISOString(), "2026-11-30T23:00:00.000Z");
        assert.equal(to.toISOString(), "2026-12-31T23:00:00.000Z");
    });

    it("takes date-times as written, with their time zone", async () => {
        const { stats, service } = setup();

        await service.routeStats({ from: "2026-06-01T10:00:00+02:00", to: "2026-06-30T00:00:00Z" });

        const { from, to } = sent(stats);
        assert.equal(from.toISOString(), "2026-06-01T08:00:00.000Z");
        assert.equal(to.toISOString(), "2026-06-30T00:00:00.000Z");
    });

    it("counts 365 days back from the given to when from is missing", async () => {
        const { stats, service } = setup();

        await service.routeStats({ to: "2026-06-30T00:00:00Z" });

        assert.equal(sent(stats).from.toISOString(), "2025-06-30T00:00:00.000Z");
    });

    it("bounds the limit between 1 and the maximum", async () => {
        const { stats, service } = setup();

        await service.routeStats({ limit: 500 });
        await service.routeStats({ limit: 0 });

        assert.equal(stats.routeStats.mock.calls[0].arguments[0].limit, STATS_LIMIT_MAX);
        assert.equal(stats.routeStats.mock.calls[1].arguments[0].limit, 1);
    });

    it("returns an empty list when no trip leaves in the period", async () => {
        const { service } = setup({ routes: [] });
        assert.deepEqual(await service.routeStats(), []);
    });

    for (const [name, criteria, field] of [
        ["a limit that is not an integer", { limit: 2.5 }, "limit"],
        ["a date-time without time zone", { from: "2026-12-01T10:00:00" }, "from"],
        ["a date in another format", { to: "01/12/2026" }, "to"],
        ["a date that does not exist", { from: "2026-02-30" }, "from"],
        ["a date that is not a string", { to: 20261201 }, "to"],
        ["from equal to to", { from: "2026-12-01T00:00:00Z", to: "2026-12-01T00:00:00Z" }, "from"],
        ["from after to", { from: "2026-12-02", to: "2026-12-01" }, "from"],
        ["a period over the maximum", { from: "2025-01-01", to: "2026-12-01" }, "from"],
        ["from far in the past without to", { from: "2020-01-01" }, "from"],
    ]) {
        it(`answers 400 for ${name}, without reading MongoDB`, async () => {
            const { stats, service } = setup();
            await assert.rejects(service.routeStats(criteria), (err) => {
                assert.equal(err.status, 400);
                assert.equal(err.details[0].field, field);
                return true;
            });
            assert.equal(stats.routeStats.mock.callCount(), 0);
        });
    }

    it(`accepts a period of exactly ${STATS_PERIOD_DAYS_MAX} days`, async () => {
        const { stats, service } = setup();
        await service.routeStats({ from: "2025-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" });
        assert.equal(stats.routeStats.mock.callCount(), 1);
    });

    it("answers 503 when MongoDB is down", async (t) => {
        quiet(t);
        const { stats, service } = setup();
        stats.routeStats.mock.mockImplementation(down);
        await assert.rejects(service.routeStats(), { status: 503 });
    });

    it("lets a broken query through as is (500)", async () => {
        const { stats, service } = setup();
        stats.routeStats.mock.mockImplementation(async () => Promise.reject(new TypeError("bug")));
        await assert.rejects(service.routeStats(), TypeError);
    });
});

describe("tripStatsService.driverStats (Q28)", () => {
    it("returns the figures of the driver, id in lowercase", async () => {
        const { stats, service } = setup();

        assert.deepEqual(await service.driverStats(DRIVER_ID.toUpperCase()), DRIVER);
        assert.equal(stats.driverStats.mock.calls[0].arguments[0], DRIVER_ID);
    });

    it("returns a count of 0 and no average for a driver with no trip", async () => {
        const { service } = setup({ driver: null });

        assert.deepEqual(await service.driverStats(DRIVER_ID), {
            driverId: DRIVER_ID,
            tripCount: 0,
            avgPrice: null,
            occupancyRate: null,
            rating: null,
            ratingCount: 0,
        });
    });

    for (const [name, value] of [
        ["a text that is not a uuid", "camille"],
        ["an object (operator injection)", { $ne: null }],
        ["no id", undefined],
    ]) {
        it(`answers 400 for ${name}, without reading MongoDB`, async () => {
            const { stats, service } = setup();
            await assert.rejects(service.driverStats(value), { status: 400 });
            assert.equal(stats.driverStats.mock.callCount(), 0);
        });
    }

    it("answers 503 when MongoDB is down", async (t) => {
        quiet(t);
        const { stats, service } = setup();
        stats.driverStats.mock.mockImplementation(down);
        await assert.rejects(service.driverStats(DRIVER_ID), { status: 503 });
    });
});
