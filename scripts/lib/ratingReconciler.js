import cassandra from "cassandra-driver";

const { consistencies, Long } = cassandra.types;

/** Reads of the reference rows (docs/bases/cassandra.md, "Cohérence"): they must see the reviews already written. */
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };
/**
 * Counter increments are not idempotent: the driver must never retry one or send it again speculatively. A failed one is
 * not sent again either: running the reconciliation again reads the counters and computes the gap anew.
 */
const COUNTER_WRITE = { ...QUORUM, isIdempotent: false };

/** Rows of reviews_by_user, and of the DISTINCT reads, per round trip. */
export const PAGE_SIZE = 500;
/**
 * A user whose last review is more recent is skipped: the API writes reviews_by_user (Q17 step 3) before the increment
 * (step 4), so a review that young may not be counted yet, and adding it as a gap would count it twice.
 */
export const QUIET_MS = 60_000;

export const ROLES = ["driver", "passenger"];
/** Role of the rated user, from the role of the author: a passenger rates the driver, and the other way round. */
const TARGET_ROLE = { passenger: "driver", driver: "passenger" };

const SELECT_REVIEWS = "SELECT author_role, rating, created_at FROM reviews_by_user WHERE target_user_id = ?";
const SELECT_COUNTERS = "SELECT role, rating_sum, rating_count FROM user_rating WHERE user_id = ?";
const ADD_GAP =
    "UPDATE user_rating SET rating_sum = rating_sum + ?, rating_count = rating_count + ? WHERE user_id = ? AND role = ?";
// Partition keys only: DISTINCT reads one entry per partition, page by page, without ALLOW FILTERING.
const SELECT_REVIEWED_USERS = "SELECT DISTINCT target_user_id FROM reviews_by_user";
const SELECT_RATED_USERS = "SELECT DISTINCT user_id FROM user_rating";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Arguments of reconcile-ratings.js: exactly one of --user <user_id> and --all; --yes to write the gaps.
 * @param {string[]} argv
 * @returns {{ userId: string | null, apply: boolean }} userId in lower case; null: every user
 */
export function parseArgs(argv) {
    let userId = null;
    let all = false;
    let apply = false;
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === "--yes") apply = true;
        else if (arg === "--all") all = true;
        else if (arg === "--user") {
            userId = argv[i + 1] ?? "";
            i += 1;
            if (!UUID.test(userId)) throw new Error("--user expects a user id (uuid)");
        } else throw new Error(`unknown argument ${arg} (--user <user_id> or --all, then --yes to write)`);
    }
    if (all === (userId !== null)) throw new Error("give either --user <user_id> or --all");
    return { userId: userId?.toLowerCase() ?? null, apply };
}

/** A counter column comes back as a Long, or null when it was never incremented. */
const counter = (value) => (value == null ? 0 : value.toNumber());

const zeros = () => Object.fromEntries(ROLES.map((role) => [role, { sum: 0, count: 0 }]));
const sameCounters = (a, b) => ROLES.every((role) => a[role].sum === b[role].sum && a[role].count === b[role].count);

/**
 * @typedef {{ sum: number, count: number }} Counters
 * @typedef {{ role: string, stored: Counters, expected: Counters, gap: Counters }} RoleCheck
 * @typedef {{ userId: string, status: "ok" | "drift" | "fixed" | "skipped" | "failed", reason?: string,
 *   roles: RoleCheck[] }} UserResult
 *   ok: counters equal to the reviews; drift: a gap, not written (without --yes); fixed: gap added; skipped: not
 *   compared (reason), to run again later; failed: an increment failed, to run again (the gap is read anew)
 */

/**
 * Reconciles the rating counters (user_rating, Q19) with the reviews (reviews_by_user, Q18): for a user and a role, the
 * sum and the number of the ratings received are computed from the reviews, and the gap is added to the counters (a
 * counter cannot be set to a value). Procedure: docs/bases/cassandra.md, "Recalculer une note" (issue #122).
 * @param {{ client: { execute: Function }, now?: () => Date, quietMs?: number }} deps Cassandra client; replaced in tests
 */
export function createRatingReconciler({ client, now = () => new Date(), quietMs = QUIET_MS }) {
    async function readCounters(userId) {
        const counters = zeros();
        for (const row of (await client.execute(SELECT_COUNTERS, [userId], QUORUM)).rows) {
            if (row.role in counters) counters[row.role] = { sum: counter(row.rating_sum), count: counter(row.rating_count) };
        }
        return counters;
    }

    /** Sum and number of the ratings received per role, and the date of the last review (the first row: DESC). */
    async function readReviews(userId) {
        const expected = zeros();
        let lastReviewAt = null;
        let pageState;
        do {
            const page = await client.execute(SELECT_REVIEWS, [userId], { ...QUORUM, fetchSize: PAGE_SIZE, pageState });
            for (const row of page.rows) {
                lastReviewAt ??= row.created_at;
                const role = TARGET_ROLE[row.author_role];
                // Another author_role cannot be counted in any role; the model never writes one.
                if (!role) continue;
                expected[role].sum += row.rating;
                expected[role].count += 1;
            }
            pageState = page.pageState;
        } while (pageState);
        return { expected, lastReviewAt };
    }

    async function* distinctIds(query, column) {
        let pageState;
        do {
            const page = await client.execute(query, [], { ...QUORUM, fetchSize: PAGE_SIZE, pageState });
            for (const row of page.rows) yield row[column];
            pageState = page.pageState;
        } while (pageState);
    }

    /**
     * Compares the counters of a user with the reviews, both roles, and adds the gaps when `apply`. Skipped when a
     * review is younger than quietMs, or when the counters changed during the read of the reviews: a review was being
     * written, and its increment would be counted twice.
     * @param {import("cassandra-driver").types.Uuid} userId
     * @param {{ apply?: boolean }} [options]
     * @returns {Promise<UserResult>}
     */
    async function reconcileUser(userId, { apply = false } = {}) {
        const before = await readCounters(userId);
        const { expected, lastReviewAt } = await readReviews(userId);
        const after = await readCounters(userId);
        const roles = ROLES.map((role) => ({
            role,
            stored: after[role],
            expected: expected[role],
            gap: { sum: expected[role].sum - after[role].sum, count: expected[role].count - after[role].count },
        }));
        const result = { userId: userId.toString(), roles };

        if (lastReviewAt && now().getTime() - lastReviewAt.getTime() < quietMs) {
            return { ...result, status: "skipped", reason: `review younger than ${quietMs / 1000} s` };
        }
        if (!sameCounters(before, after)) return { ...result, status: "skipped", reason: "counters changed during the read" };

        const drifts = roles.filter(({ gap }) => gap.sum !== 0 || gap.count !== 0);
        if (drifts.length === 0) return { ...result, status: "ok" };
        if (!apply) return { ...result, status: "drift" };

        for (const { role, gap } of drifts) {
            try {
                await client.execute(
                    ADD_GAP,
                    [Long.fromNumber(gap.sum), Long.fromNumber(gap.count), userId, role],
                    COUNTER_WRITE,
                );
            } catch (err) {
                // Applied or not, unknown: never sent again here. The next run reads the counters and finds the gap left.
                return { ...result, status: "failed", reason: `increment of ${role} failed: ${err.message}` };
            }
        }
        return { ...result, status: "fixed" };
    }

    return {
        reconcileUser,

        /**
         * Every user with reviews or counters: the partitions of reviews_by_user, then those of user_rating not seen
         * yet (counters left without a review). Users one after the other: a maintenance run, not an API query.
         * @param {{ apply?: boolean, onResult?: (result: UserResult) => void }} [options]
         * @returns {Promise<{ users: number, ok: number, drift: number, fixed: number, skipped: number, failed: number }>}
         */
        async reconcileAll({ apply = false, onResult = () => {} } = {}) {
            const summary = { users: 0, ok: 0, drift: 0, fixed: 0, skipped: 0, failed: 0 };
            const seen = new Set();
            const sources = [distinctIds(SELECT_REVIEWED_USERS, "target_user_id"), distinctIds(SELECT_RATED_USERS, "user_id")];
            for (const ids of sources) {
                for await (const userId of ids) {
                    const key = userId.toString();
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const result = await reconcileUser(userId, { apply });
                    summary.users += 1;
                    summary[result.status] += 1;
                    onResult(result);
                }
            }
            return summary;
        },
    };
}
