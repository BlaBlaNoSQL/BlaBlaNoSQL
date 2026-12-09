/**
 * Calls `task` on every item, at most `concurrency` at a time, in the order of the items. The first error stops the
 * items not started yet, waits for the ones under way, then is thrown.
 * @template T
 * @param {T[]} items
 * @param {number} concurrency 1 or more
 * @param {(item: T) => Promise<unknown>} task
 * @returns {Promise<void>}
 */
export async function runPool(items, concurrency, task) {
    let next = 0;
    let failure = null;
    async function worker() {
        while (next < items.length && !failure) {
            const item = items[next];
            next += 1;
            try {
                await task(item);
            } catch (err) {
                failure ??= err;
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    if (failure) throw failure;
}
