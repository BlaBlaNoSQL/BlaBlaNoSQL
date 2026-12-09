/** Number of ids looked at, and removed, in one step of a sweep. */
export const SWEEP_CHUNK = 50;

/**
 * Removes the rows an interrupted load test left above the ids the current run uses.
 *
 * The ids are numbered from 1. A clean-up cut short (second Ctrl+C, a failed delete) can leave a hole, so the sweep does
 * not stop at the first empty window below `upTo`, the largest id any earlier run announced. Past it, it keeps going
 * while a window still holds something, which covers a marker that was lost (Redis restarted).
 *
 * @param {object} args
 * @param {number} args.from First id to look at (the first one this run does not use)
 * @param {number} args.upTo Largest id an earlier run may have written (0 when unknown)
 * @param {(numbers: number[]) => Promise<number[]>} args.exists Which of these ids are still in the database
 * @param {(numbers: number[]) => Promise<unknown[]>} args.remove Removes these ids and returns the failures
 * @param {number} [args.chunk] Ids per step
 * @returns {Promise<{ removed: number, failures: unknown[] }>}
 */
export async function sweepLeftovers({ from, upTo, exists, remove, chunk = SWEEP_CHUNK }) {
    let removed = 0;
    const failures = [];
    for (let start = from; ; start += chunk) {
        const window = Array.from({ length: chunk }, (_, i) => start + i);
        const found = await exists(window);
        if (found.length === 0) {
            if (start + chunk > upTo) break;
            continue;
        }
        const failed = await remove(found);
        failures.push(...failed);
        removed += Math.max(0, found.length - failed.length);
    }
    return { removed, failures };
}
