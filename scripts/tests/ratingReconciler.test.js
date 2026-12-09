import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { createRatingReconciler, PAGE_SIZE, parseArgs, QUIET_MS } from "../lib/ratingReconciler.js";

const { consistencies, Long, Uuid } = cassandra.types;

const NOW = new Date("2026-12-09T19:00:00Z");
const OLD = new Date("2026-12-08T10:00:00Z");
const ALICE = "00000000-0000-4000-8000-0000000000a1";
const BOB = "00000000-0000-4000-8000-0000000000b2";
const CAROL = "00000000-0000-4000-8000-0000000000c3";

/** A reviews_by_user row as the driver returns it. */
const review = (authorRole, rating, createdAt = OLD) => ({ author_role: authorRole, rating, created_at: createdAt });

/**
 * Fake Cassandra client.
 * @param {{ reviews?: Record<string, object[][]>, counters?: Record<string, Array<Record<string, [number, number]>>>,
 *   reviewed?: string[][], rated?: string[][], failAdd?: boolean }} data
 *   reviews: pages of reviews_by_user per user, most recent first; counters: successive answers of user_rating per user
 *   (role -> [sum, count]), the last one repeated; reviewed, rated: pages of the DISTINCT reads
 */
function fakeClient({ reviews = {}, counters = {}, reviewed = [[]], rated = [[]], failAdd = false } = {}) {
    const counterReads = {};
    const paged = (pages, pageState) => {
        const index = pageState ?? 0;
        return { rows: pages[index] ?? [], pageState: index + 1 < pages.length ? index + 1 : undefined };
    };
    return {
        execute: mock.fn(async (query, params, options) => {
            if (query.startsWith("SELECT DISTINCT target_user_id")) {
                const pages = reviewed.map((ids) => ids.map((id) => ({ target_user_id: Uuid.fromString(id) })));
                return paged(pages, options.pageState);
            }
            if (query.startsWith("SELECT DISTINCT user_id")) {
                return paged(
                    rated.map((ids) => ids.map((id) => ({ user_id: Uuid.fromString(id) }))),
                    options.pageState,
                );
            }
            const id = params[2]?.toString() ?? params[0].toString();
            if (query.includes("FROM reviews_by_user")) return paged(reviews[id] ?? [[]], options.pageState);
            if (query.includes("FROM user_rating")) {
                const answers = counters[id] ?? [{}];
                const n = counterReads[id] ?? 0;
                counterReads[id] = n + 1;
                const answer = answers[Math.min(n, answers.length - 1)];
                const rows = Object.entries(answer).map(([role, [sum, count]]) => ({
                    role,
                    rating_sum: Long.fromNumber(sum),
                    rating_count: Long.fromNumber(count),
                }));
                return { rows };
            }
            if (query.startsWith("UPDATE user_rating")) {
                if (failAdd) throw new Error("Operation timed out");
                return { rows: [] };
            }
            throw new Error(`unexpected query ${query}`);
        }),
    };
}

const reconciler = (client, quietMs = QUIET_MS) => createRatingReconciler({ client, now: () => NOW, quietMs });
const updates = (client) => client.execute.mock.calls.filter((c) => c.arguments[0].startsWith("UPDATE"));
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };

describe("ratingReconciler", () => {
    describe("reconcileUser", () => {
        it("finds no gap when the counters match the reviews of each role", async () => {
            const client = fakeClient({
                reviews: { [ALICE]: [[review("passenger", 5), review("passenger", 3), review("driver", 4)]] },
                counters: { [ALICE]: [{ driver: [8, 2], passenger: [4, 1] }] },
            });

            const result = await reconciler(client).reconcileUser(Uuid.fromString(ALICE), { apply: true });

            assert.equal(result.status, "ok");
            assert.equal(result.userId, ALICE);
            assert.deepEqual(result.roles, [
                { role: "driver", stored: { sum: 8, count: 2 }, expected: { sum: 8, count: 2 }, gap: { sum: 0, count: 0 } },
                {
                    role: "passenger",
                    stored: { sum: 4, count: 1 },
                    expected: { sum: 4, count: 1 },
                    gap: { sum: 0, count: 0 },
                },
            ]);
            assert.equal(updates(client).length, 0);
        });

        it("counts a review written by a passenger for the driver role, and the other way round", async () => {
            const client = fakeClient({ reviews: { [ALICE]: [[review("passenger", 2), review("driver", 5)]] } });

            const { roles } = await reconciler(client).reconcileUser(Uuid.fromString(ALICE));

            assert.deepEqual(roles[0].expected, { sum: 2, count: 1 });
            assert.deepEqual(roles[1].expected, { sum: 5, count: 1 });
        });

        it("reports a gap without writing anything, unless asked to apply", async () => {
            const client = fakeClient({
                reviews: { [ALICE]: [[review("passenger", 5), review("passenger", 4)]] },
                counters: { [ALICE]: [{ driver: [5, 1] }] },
            });

            const result = await reconciler(client).reconcileUser(Uuid.fromString(ALICE));

            assert.equal(result.status, "drift");
            assert.deepEqual(result.roles[0].gap, { sum: 4, count: 1 });
            assert.equal(updates(client).length, 0);
        });

        it("adds the gap of each role off, once, never retried by the driver", async () => {
            const client = fakeClient({
                reviews: { [ALICE]: [[review("passenger", 5), review("passenger", 4), review("driver", 3)]] },
                // driver missed one review; passenger counted one too many (an increment replayed by hand, say)
                counters: { [ALICE]: [{ driver: [5, 1], passenger: [7, 2] }] },
            });

            const result = await reconciler(client).reconcileUser(Uuid.fromString(ALICE), { apply: true });

            assert.equal(result.status, "fixed");
            const calls = updates(client);
            assert.equal(calls.length, 2);
            const [query, params, options] = calls[0].arguments;
            assert.equal(
                query,
                "UPDATE user_rating SET rating_sum = rating_sum + ?, rating_count = rating_count + ? WHERE user_id = ? AND role = ?",
            );
            assert.deepEqual(
                params.map((p) => p.toString()),
                ["4", "1", ALICE, "driver"],
            );
            assert.deepEqual(options, { ...QUORUM, isIdempotent: false });
            assert.deepEqual(
                calls[1].arguments[1].map((p) => p.toString()),
                ["-4", "-1", ALICE, "passenger"],
            );
        });

        it("brings counters without any review back to zero", async () => {
            const client = fakeClient({ counters: { [ALICE]: [{ driver: [9, 2] }] } });

            const result = await reconciler(client).reconcileUser(Uuid.fromString(ALICE), { apply: true });

            assert.equal(result.status, "fixed");
            assert.deepEqual(
                updates(client)[0].arguments[1].map((p) => p.toString()),
                ["-9", "-2", ALICE, "driver"],
            );
        });

        it("reads every page of the reviews, in LOCAL_QUORUM", async () => {
            const client = fakeClient({
                reviews: { [ALICE]: [[review("passenger", 5)], [review("passenger", 1)], [review("passenger", 3)]] },
            });

            const { roles } = await reconciler(client).reconcileUser(Uuid.fromString(ALICE));

            assert.deepEqual(roles[0].expected, { sum: 9, count: 3 });
            const reads = client.execute.mock.calls.filter((c) => c.arguments[0].includes("FROM reviews_by_user"));
            assert.deepEqual(
                reads.map((c) => c.arguments[2]),
                [
                    { ...QUORUM, fetchSize: PAGE_SIZE, pageState: undefined },
                    { ...QUORUM, fetchSize: PAGE_SIZE, pageState: 1 },
                    { ...QUORUM, fetchSize: PAGE_SIZE, pageState: 2 },
                ],
            );
            const counterReads = client.execute.mock.calls.filter((c) => c.arguments[0].includes("FROM user_rating"));
            for (const call of counterReads) assert.deepEqual(call.arguments[2], QUORUM);
        });

        it("ignores a review with an unknown author_role", async () => {
            const client = fakeClient({ reviews: { [ALICE]: [[review("admin", 5), review("passenger", 4)]] } });

            const { roles } = await reconciler(client).reconcileUser(Uuid.fromString(ALICE));

            assert.deepEqual(roles[0].expected, { sum: 4, count: 1 });
            assert.deepEqual(roles[1].expected, { sum: 0, count: 0 });
        });

        it("skips a user whose last review is too recent: its increment may still be on its way", async () => {
            const recent = new Date(NOW.getTime() - QUIET_MS + 1000);
            const client = fakeClient({ reviews: { [ALICE]: [[review("passenger", 5, recent), review("passenger", 4)]] } });

            const result = await reconciler(client).reconcileUser(Uuid.fromString(ALICE), { apply: true });

            assert.equal(result.status, "skipped");
            assert.match(result.reason, /review younger than 60 s/);
            assert.equal(updates(client).length, 0);
        });

        it("skips a user whose counters changed during the read of the reviews", async () => {
            const client = fakeClient({
                reviews: { [ALICE]: [[review("passenger", 5), review("passenger", 4)]] },
                counters: { [ALICE]: [{ driver: [5, 1] }, { driver: [9, 2] }] },
            });

            const result = await reconciler(client).reconcileUser(Uuid.fromString(ALICE), { apply: true });

            assert.equal(result.status, "skipped");
            assert.equal(result.reason, "counters changed during the read");
            assert.equal(updates(client).length, 0);
        });

        it("reports a failed increment without sending it again", async () => {
            const client = fakeClient({
                reviews: { [ALICE]: [[review("passenger", 5)]] },
                failAdd: true,
            });

            const result = await reconciler(client).reconcileUser(Uuid.fromString(ALICE), { apply: true });

            assert.equal(result.status, "failed");
            assert.match(result.reason, /increment of driver failed: Operation timed out/);
            assert.equal(updates(client).length, 1);
        });
    });

    describe("reconcileAll", () => {
        it("checks each user with reviews, then each user with counters only, once", async () => {
            const client = fakeClient({
                reviewed: [[ALICE], [BOB]],
                rated: [[BOB, CAROL]],
                reviews: { [ALICE]: [[review("passenger", 4)]], [BOB]: [[review("driver", 2)]] },
                counters: { [ALICE]: [{ driver: [4, 1] }], [CAROL]: [{ driver: [5, 1] }] },
            });
            const results = [];

            const summary = await reconciler(client).reconcileAll({ apply: true, onResult: (r) => results.push(r) });

            assert.deepEqual(summary, { users: 3, ok: 1, drift: 0, fixed: 2, skipped: 0, failed: 0 });
            assert.deepEqual(
                results.map((r) => [r.userId, r.status]),
                [
                    [ALICE, "ok"],
                    [BOB, "fixed"],
                    [CAROL, "fixed"],
                ],
            );
            const distinct = client.execute.mock.calls.filter((c) => c.arguments[0].startsWith("SELECT DISTINCT"));
            assert.deepEqual(distinct[0].arguments[2], { ...QUORUM, fetchSize: PAGE_SIZE, pageState: undefined });
            assert.equal(distinct.length, 3);
        });

        it("writes nothing without apply, and counts the users with a gap", async () => {
            const client = fakeClient({ reviewed: [[ALICE]], reviews: { [ALICE]: [[review("passenger", 4)]] } });

            const summary = await reconciler(client).reconcileAll();

            assert.deepEqual(summary, { users: 1, ok: 0, drift: 1, fixed: 0, skipped: 0, failed: 0 });
            assert.equal(updates(client).length, 0);
        });

        it("goes on after a failed or skipped user", async () => {
            const recent = new Date(NOW.getTime() - 1000);
            const client = fakeClient({
                reviewed: [[ALICE, BOB]],
                reviews: { [ALICE]: [[review("passenger", 4, recent)]], [BOB]: [[review("passenger", 3)]] },
                failAdd: true,
            });

            const summary = await reconciler(client).reconcileAll({ apply: true });

            assert.deepEqual(summary, { users: 2, ok: 0, drift: 0, fixed: 0, skipped: 1, failed: 1 });
        });
    });

    describe("parseArgs", () => {
        it("reads one user, in lower case, without writing by default", () => {
            assert.deepEqual(parseArgs(["--user", ALICE.toUpperCase()]), { userId: ALICE, apply: false });
        });

        it("reads --all and --yes", () => {
            assert.deepEqual(parseArgs(["--all", "--yes"]), { userId: null, apply: true });
        });

        it("refuses a missing or malformed user id", () => {
            assert.throws(() => parseArgs(["--user"]), /expects a user id/);
            assert.throws(() => parseArgs(["--user", "1; DROP TABLE users"]), /expects a user id/);
        });

        it("requires exactly one of --user and --all", () => {
            assert.throws(() => parseArgs([]), /either --user <user_id> or --all/);
            assert.throws(() => parseArgs(["--all", "--user", ALICE]), /either --user <user_id> or --all/);
            assert.throws(() => parseArgs(["--yes"]), /either --user <user_id> or --all/);
        });

        it("refuses an unknown argument", () => {
            assert.throws(() => parseArgs(["--all", "--force"]), /unknown argument --force/);
        });
    });
});
