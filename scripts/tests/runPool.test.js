import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runPool } from "../lib/runPool.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("runPool", () => {
    it("runs every item, never more than `concurrency` at a time", async () => {
        let running = 0;
        let highest = 0;
        const done = [];
        await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
            running += 1;
            highest = Math.max(highest, running);
            await tick();
            done.push(item);
            running -= 1;
        });
        assert.deepEqual(done.sort(), [1, 2, 3, 4, 5, 6, 7]);
        assert.equal(highest, 3);
    });

    it("does nothing with no item", async () => {
        await runPool([], 4, async () => assert.fail("no item to run"));
    });

    it("stops starting items after an error, then throws it", async () => {
        const started = [];
        await assert.rejects(
            runPool([1, 2, 3, 4, 5], 1, async (item) => {
                started.push(item);
                if (item === 2) throw new Error("item 2");
            }),
            /item 2/,
        );
        assert.deepEqual(started, [1, 2]);
    });
});
