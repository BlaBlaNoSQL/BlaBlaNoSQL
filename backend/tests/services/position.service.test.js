import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildRoute, computeProgress, distanceMeters, SAME_PLACE_TOLERANCE_M } from "../../services/position.service.js";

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
