import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildRoute, computeProgress, distanceMeters } from "../../services/position.service.js";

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

        it("is 0 for a route whose points are all the same", () => {
            assert.equal(computeProgress(buildRoute([TOURS, TOURS]), TOURS), 0);
        });
    });
});
