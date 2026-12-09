import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import {
    buildRoute,
    computeProgress,
    createPositionService,
    distanceMeters,
    SAME_PLACE_TOLERANCE_M,
} from "../../services/position.service.js";

// Limoges -> Poitiers -> Tours: two legs of different lengths, so a straight line would give wrong results
const LIMOGES = [45.8336, 1.2611];
const POITIERS = [46.5802, 0.3404];
const TOURS = [47.3941, 0.6848];
const route = buildRoute([LIMOGES, POITIERS, TOURS]);

/** Point at fraction f between a and b (small enough legs for a linear mix to stay on the segment). */
const between = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];

describe("position.service", () => {
    describe("distanceMeters", () => {
        it("matches the known distance between two cities", () => {
            // Limoges - Poitiers: about 110 km as the crow flies
            assert.ok(Math.abs(distanceMeters(LIMOGES, POITIERS) - 110_000) < 2_000);
        });

        it("is 0 between a point and itself", () => {
            assert.equal(distanceMeters(TOURS, TOURS), 0);
        });
    });

    describe("buildRoute", () => {
        it("stores the cumulative distance of each point", () => {
            assert.equal(route.cumulative[0], 0);
            assert.equal(route.cumulative[1], distanceMeters(LIMOGES, POITIERS));
            assert.equal(route.length, distanceMeters(LIMOGES, POITIERS) + distanceMeters(POITIERS, TOURS));
        });

        it("refuses a route with less than two points", () => {
            assert.throws(() => buildRoute([LIMOGES]), /at least two points/);
            assert.throws(() => buildRoute(undefined), /at least two points/);
        });
    });

    describe("computeProgress", () => {
        it("is 0 at the departure", () => {
            assert.equal(computeProgress(route, LIMOGES), 0);
        });

        it("is 1 at the arrival", () => {
            assert.equal(computeProgress(route, TOURS), 1);
        });

        it("follows the route, not the straight line, at an intermediate point", () => {
            const expected = route.cumulative[1] / route.length;
            assert.ok(Math.abs(computeProgress(route, POITIERS) - expected) < 1e-9);
            assert.ok(expected > 0.5, "Poitiers is past half of this route, though not half of the straight line");
        });

        it("grows along a leg", () => {
            const quarter = computeProgress(route, between(LIMOGES, POITIERS, 0.25));
            const half = computeProgress(route, between(LIMOGES, POITIERS, 0.5));
            const expectedHalf = (0.5 * route.cumulative[1]) / route.length;
            assert.ok(quarter < half);
            assert.ok(Math.abs(half - expectedHalf) < 0.01);
        });

        it("matches a point off the road to the closest spot on it", () => {
            const onRoad = computeProgress(route, between(POITIERS, TOURS, 0.5));
            const offRoad = computeProgress(route, [between(POITIERS, TOURS, 0.5)[0], 0.6]);
            assert.ok(Math.abs(onRoad - offRoad) < 0.02);
        });

        it("stays between 0 and 1 before the departure and after the arrival", () => {
            assert.equal(computeProgress(route, [45.5, 1.6]), 0);
            assert.equal(computeProgress(route, [47.8, 0.8]), 1);
        });

        it("ignores a repeated point in the route", () => {
            const withRepeat = buildRoute([LIMOGES, LIMOGES, POITIERS]);
            assert.equal(computeProgress(withRepeat, LIMOGES), 0);
            assert.equal(computeProgress(withRepeat, POITIERS), 1);
        });

        describe("on a route that passes twice in the same place", () => {
            // Round trip Limoges -> Poitiers -> Limoges, the case raised in the review of #66
            const roundTrip = buildRoute([LIMOGES, POITIERS, LIMOGES]);

            it("is 0 at the departure and 1 back at the same place at the end", () => {
                assert.equal(computeProgress(roundTrip, LIMOGES), 0);
                assert.equal(computeProgress(roundTrip, LIMOGES, 0.9), 1);
            });

            it("tells the way out from the way back at the same spot", () => {
                const spot = between(LIMOGES, POITIERS, 0.5);
                assert.ok(Math.abs(computeProgress(roundTrip, spot) - 0.25) < 0.01);
                assert.ok(Math.abs(computeProgress(roundTrip, spot, 0.5) - 0.75) < 0.01);
            });

            it("does not jump to a later passage drawn a few metres away", () => {
                // Way back drawn about 30 m east of the way out, as two lanes of a road would be
                const shifted = (p) => [p[0], p[1] + 0.0004];
                const lanes = buildRoute([LIMOGES, POITIERS, shifted(POITIERS), shifted(LIMOGES)]);
                const onWayBackLane = shifted(between(LIMOGES, POITIERS, 0.2));
                assert.ok(computeProgress(lanes, onWayBackLane) < 0.2);
                assert.ok(SAME_PLACE_TOLERANCE_M >= 30);
            });

            it("follows a trip position by position, never going back", () => {
                const points = [0, 0.25, 0.5, 0.75, 1].map((f) => between(LIMOGES, POITIERS, f));
                const track = [...points, ...points.slice(0, -1).reverse()];
                const progress = [];
                for (const point of track) progress.push(computeProgress(roundTrip, point, progress.at(-1) ?? 0));
                for (let i = 1; i < progress.length; i++) assert.ok(progress[i] >= progress[i - 1]);
                assert.equal(progress[0], 0);
                assert.equal(progress.at(-1), 1);
            });
        });

        it("never returns less than the previous progress", () => {
            assert.equal(computeProgress(route, LIMOGES, 0.4), 0.4);
        });

        it("is 0 for a route whose points are all the same", () => {
            assert.equal(computeProgress(buildRoute([TOURS, TOURS]), TOURS), 0);
        });
    });
});

describe("positionService", () => {
    const TRIP_ID = "11111111-1111-4111-8111-111111111111";
    const DRIVER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const PASSENGER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const NOW = new Date("2026-12-18T10:00:00.000Z");
    // Limoges to Tours: the middle of the straight line is half of the trip
    const TRIP = {
        id: TRIP_ID,
        driverId: DRIVER_ID,
        origin: { city: "Limoges", lat: LIMOGES[0], lon: LIMOGES[1] },
        destination: { city: "Tours", lat: TOURS[0], lon: TOURS[1] },
        createdAt: "2026-12-01T09:00:00.000Z",
    };
    const MIDDLE = [(LIMOGES[0] + TOURS[0]) / 2, (LIMOGES[1] + TOURS[1]) / 2];

    /** Doubles of the four models; each test replaces what it needs. */
    function setup(overrides = {}) {
        const deps = {
            trips: { findById: mock.fn(async () => TRIP) },
            live: { findCurrent: mock.fn(async () => null), save: mock.fn(async () => true) },
            history: { saveMany: mock.fn(async () => {}), findRange: mock.fn(async () => []) },
            participants: { findBookingStatus: mock.fn(async () => null) },
            ...overrides,
        };
        return { deps, service: createPositionService({ ...deps, now: () => NOW }) };
    }

    const rejectsWith = (promise, status, code) =>
        assert.rejects(promise, (err) => err.status === status && (code === undefined || err.code === code));
    const outage = () => new cassandra.errors.NoHostAvailableError({});

    describe("getDriverId", () => {
        it("returns the driver of the trip", async () => {
            assert.equal(await setup().service.getDriverId(TRIP_ID), DRIVER_ID);
        });

        it("answers 404 TRIP_NOT_FOUND for an unknown trip", async () => {
            const { service } = setup({ trips: { findById: async () => null } });
            await rejectsWith(service.getDriverId(TRIP_ID), 404, "TRIP_NOT_FOUND");
        });
    });

    describe("checkParticipant", () => {
        it("lets the driver in without reading the bookings", async () => {
            const { deps, service } = setup();
            await service.checkParticipant(TRIP_ID, DRIVER_ID);
            assert.equal(deps.participants.findBookingStatus.mock.callCount(), 0);
        });

        it("lets a passenger with a confirmed booking in", async () => {
            const { service } = setup({ participants: { findBookingStatus: async () => "confirmed" } });
            await service.checkParticipant(TRIP_ID, PASSENGER_ID);
        });

        for (const status of [null, "pending", "cancelled"]) {
            it(`refuses a user whose booking is ${status ?? "absent"} with 403`, async () => {
                const { service } = setup({ participants: { findBookingStatus: async () => status } });
                await rejectsWith(service.checkParticipant(TRIP_ID, PASSENGER_ID), 403);
            });
        }

        it("answers 404 TRIP_NOT_FOUND before any rights question", async () => {
            const { service } = setup({ trips: { findById: async () => null } });
            await rejectsWith(service.checkParticipant(TRIP_ID, DRIVER_ID), 404, "TRIP_NOT_FOUND");
        });
    });

    describe("record", () => {
        it("writes the history then the live position, with the progress along the trip", async () => {
            const { deps, service } = setup();
            const order = [];
            deps.history.saveMany.mock.mockImplementation(async () => order.push("cassandra"));
            deps.live.save.mock.mockImplementation(async () => order.push("redis"));

            const result = await service.record(TRIP_ID, { lat: MIDDLE[0], lon: MIDDLE[1], speed: 90 });

            assert.deepEqual(order, ["cassandra", "redis"]);
            assert.equal(result.ts, NOW.toISOString());
            assert.equal(result.speed, 90);
            assert.ok(Math.abs(result.progress - 0.5) < 0.01, `progress ${result.progress}`);
            const point = { lat: MIDDLE[0], lon: MIDDLE[1], speed: 90, ts: NOW.toISOString() };
            assert.deepEqual(deps.history.saveMany.mock.calls[0].arguments, [TRIP_ID, [point]]);
            assert.deepEqual(deps.live.save.mock.calls[0].arguments, [TRIP_ID, result]);
        });

        it("keeps the given time, normalized to UTC, and a missing speed as null", async () => {
            const { service } = setup();
            const ts = "2026-12-18T11:00:00+01:00";
            const result = await service.record(TRIP_ID, { lat: LIMOGES[0], lon: LIMOGES[1], ts });
            assert.equal(result.ts, "2026-12-18T10:00:00.000Z");
            assert.equal(result.speed, null);
        });

        it("never makes the progress go back below the previous one", async () => {
            const { service } = setup({ live: { findCurrent: async () => ({ progress: 0.8 }), save: async () => true } });
            const result = await service.record(TRIP_ID, { lat: MIDDLE[0], lon: MIDDLE[1] });
            assert.equal(result.progress, 0.8);
        });

        it("answers 503 and writes nothing in Redis when Cassandra is down", async (t) => {
            t.mock.method(console, "error", () => {});
            const { deps, service } = setup({ history: { saveMany: async () => Promise.reject(outage()) } });
            await rejectsWith(service.record(TRIP_ID, { lat: MIDDLE[0], lon: MIDDLE[1] }), 503);
            assert.equal(deps.live.save.mock.callCount(), 0);
        });

        it("answers 503 when Redis is down", async (t) => {
            t.mock.method(console, "error", () => {});
            const down = { findCurrent: async () => Promise.reject(new Error("down")), save: async () => true };
            const { service } = setup({ live: down });
            await rejectsWith(service.record(TRIP_ID, { lat: MIDDLE[0], lon: MIDDLE[1] }), 503);
        });
    });

    describe("getCurrent", () => {
        it("returns the live position", async () => {
            const position = { lat: 1, lon: 2, speed: 3, ts: NOW.toISOString(), progress: 0.1 };
            const { service } = setup({ live: { findCurrent: async () => position } });
            assert.equal(await service.getCurrent(TRIP_ID), position);
        });

        it("answers 404 POSITION_NOT_FOUND, not TRIP_NOT_FOUND, when the trip has no position", async () => {
            await rejectsWith(setup().service.getCurrent(TRIP_ID), 404, "POSITION_NOT_FOUND");
        });
    });

    describe("getHistory", () => {
        it("reads the given range, without reading the trip", async () => {
            const { deps, service } = setup();
            await service.getHistory(TRIP_ID, { from: "2026-12-18T08:00:00Z", to: "2026-12-18T09:00:00Z" });
            assert.deepEqual(deps.history.findRange.mock.calls[0].arguments, [
                TRIP_ID,
                "2026-12-18T08:00:00Z",
                "2026-12-18T09:00:00Z",
            ]);
            assert.equal(deps.trips.findById.mock.callCount(), 0);
        });

        it("defaults to now, and to the last 7 UTC days when the trip is older", async () => {
            const { deps, service } = setup();
            await service.getHistory(TRIP_ID, {});
            assert.deepEqual(deps.history.findRange.mock.calls[0].arguments, [
                TRIP_ID,
                "2026-12-12T00:00:00.000Z",
                NOW.toISOString(),
            ]);
        });

        it("starts at the publication of a recent trip", async () => {
            const recent = { ...TRIP, createdAt: "2026-12-17T09:00:00.000Z" };
            const { deps, service } = setup({ trips: { findById: async () => recent } });
            await service.getHistory(TRIP_ID, {});
            assert.equal(deps.history.findRange.mock.calls[0].arguments[1], recent.createdAt);
        });

        it("returns an empty list when `to` comes before the publication", async () => {
            const { deps, service } = setup();
            assert.deepEqual(await service.getHistory(TRIP_ID, { to: "2026-11-01T00:00:00Z" }), []);
            assert.equal(deps.history.findRange.mock.callCount(), 0);
        });
    });
});
