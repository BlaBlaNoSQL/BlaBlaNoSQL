import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SWEEP_CHUNK, sweepLeftovers } from "../lib/loadSweep.js";

/** A database holding `present` ids; `remove` can fail on some of them. */
function fakeStore(present, failingIds = []) {
    const rows = new Set(present);
    return {
        rows,
        reads: [],
        exists: async function (numbers) {
            this.reads.push(numbers[0]);
            return numbers.filter((n) => rows.has(n));
        },
        remove: async (numbers) => {
            const failures = [];
            for (const n of numbers) {
                if (failingIds.includes(n)) failures.push(new Error(`delete ${n} failed`));
                else rows.delete(n);
            }
            return failures;
        },
    };
}

async function sweep(store, args) {
    return sweepLeftovers({ ...args, exists: (n) => store.exists(n), remove: (n) => store.remove(n) });
}

describe("sweepLeftovers", () => {
    it("reads one window and removes nothing on a clean database", async () => {
        const store = fakeStore([]);
        const result = await sweep(store, { from: 101, upTo: 0 });
        assert.deepEqual(result, { removed: 0, failures: [] });
        assert.deepEqual(store.reads, [101]);
    });

    it("removes a block that starts right after the current run", async () => {
        const store = fakeStore(Array.from({ length: 120 }, (_, i) => 101 + i));
        const result = await sweep(store, { from: 101, upTo: 0 });
        assert.equal(result.removed, 120);
        assert.equal(store.rows.size, 0);
    });

    it("crosses a hole left by an interrupted clean-up when the marker says how far to go", async () => {
        // 2 000 ids, the clean-up was cut after the 1 500 lowest: 1 501 to 2 000 remain, far above a run of 100
        const store = fakeStore(Array.from({ length: 500 }, (_, i) => 1501 + i));
        const result = await sweep(store, { from: 101, upTo: 2000 });
        assert.equal(result.removed, 500);
        assert.equal(store.rows.size, 0);
    });

    it("stops at the first empty window once past the marker", async () => {
        const store = fakeStore([151, 152, 900]);
        const result = await sweep(store, { from: 101, upTo: 200 });
        // 900 is beyond the marker and beyond an empty window: not reached, which is what the marker is for
        assert.equal(result.removed, 2);
        assert.ok(store.rows.has(900));
    });

    it("keeps going past the marker while windows still hold rows", async () => {
        const store = fakeStore(Array.from({ length: SWEEP_CHUNK * 3 }, (_, i) => 101 + i));
        const result = await sweep(store, { from: 101, upTo: 120 });
        assert.equal(result.removed, SWEEP_CHUNK * 3);
    });

    it("reports the failures and counts only what was removed", async () => {
        const store = fakeStore([101, 102, 103], [102]);
        const result = await sweep(store, { from: 101, upTo: 0, chunk: 2 });
        assert.equal(result.failures.length, 1);
        assert.equal(result.removed, 2);
        assert.ok(store.rows.has(102));
    });
});
