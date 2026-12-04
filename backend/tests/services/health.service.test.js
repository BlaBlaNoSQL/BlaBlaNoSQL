import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createHealthService } from "../../services/health.service.js";

const up = async () => {};

describe("healthService", () => {
    it("reports each database, and one failure does not hide the others", async (t) => {
        const logError = t.mock.method(console, "error", () => {});
        const service = createHealthService({
            cassandra: up,
            redis: async () => {
                throw new Error("ECONNREFUSED");
            },
            mongodb: up,
        });

        assert.deepEqual(await service.getHealth(), {
            status: "ok",
            services: { cassandra: "up", redis: "down", mongodb: "up" },
        });
        assert.equal(logError.mock.calls[0].arguments[0], "health: redis is down (ECONNREFUSED)");
    });

    it("reports a database that never answers as down", async (t) => {
        t.mock.method(console, "error", () => {});
        t.mock.timers.enable({ apis: ["setTimeout"] });
        const health = createHealthService({ cassandra: () => new Promise(() => {}) }).getHealth();

        t.mock.timers.tick(2000);
        assert.deepEqual((await health).services, { cassandra: "down" });
    });

    it("keeps the result 5 seconds, then checks again", async (t) => {
        t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
        const check = mock.fn(up);
        const service = createHealthService({ cassandra: check });

        await Promise.all([service.getHealth(), service.getHealth()]);
        t.mock.timers.tick(4999);
        await service.getHealth();
        assert.equal(check.mock.callCount(), 1);

        t.mock.timers.tick(1);
        await service.getHealth();
        assert.equal(check.mock.callCount(), 2);
    });
});
