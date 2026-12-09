// BlaBlaNoSQL: reconciles the rating counters (user_rating) with the reviews (reviews_by_user), issue #122. Usage and
// behaviour: docs/bases/cassandra.md, "Recalculer une note".
//
//   npm run reconcile:ratings -- --user <user_id>          (from scripts/; shows the gaps of one user, both roles)
//   npm run reconcile:ratings -- --all                     (every user with reviews or counters)
//   npm run reconcile:ratings -- --all --yes               (adds the gaps to the counters)
//
// Without --yes, nothing is written: the gaps are only shown. Exit code 1 when a user was skipped (review too recent,
// counters changed during the read) or an increment failed: run it again later, the gap is read anew.
// After a fixed driver rating, the search copy follows with the next review, or now with npm run reindex:mongo -- --yes.
// Connection: the API account of ../.env (CASSANDRA_*), never the administration account.

import cassandra from "cassandra-driver";
import { createRatingReconciler, parseArgs } from "./lib/ratingReconciler.js";

const { Uuid } = cassandra.types;

function requireEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`missing environment variable ${name} (see .env.example)`);
    return value;
}

const counters = ({ sum, count }) => `${sum}/${count}`;
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

/** One line per role with a gap, or one line for the user when nothing is off. */
function report({ userId, status, reason, roles }) {
    const label = { ok: "ok", drift: "gap, not written (add --yes)", fixed: "fixed", skipped: "skipped", failed: "failed" };
    const lines = roles
        .filter(({ gap }) => gap.sum !== 0 || gap.count !== 0)
        .map(
            ({ role, stored, expected, gap }) =>
                `  ${role}: counters ${counters(stored)}, reviews ${counters(expected)}, gap ${signed(gap.sum)}/${signed(gap.count)}`,
        );
    const out = status === "failed" || status === "skipped" ? console.error : console.info;
    out(`${userId}: ${label[status]}${reason ? ` (${reason})` : ""}`);
    for (const line of lines) out(line);
}

async function main(argv) {
    const { userId, apply } = parseArgs(argv);
    const client = new cassandra.Client({
        contactPoints: requireEnv("CASSANDRA_CONTACT_POINTS").split(","),
        localDataCenter: requireEnv("CASSANDRA_LOCAL_DC"),
        keyspace: requireEnv("CASSANDRA_KEYSPACE"),
        authProvider: new cassandra.auth.PlainTextAuthProvider(requireEnv("CASSANDRA_USER"), requireEnv("CASSANDRA_PASSWORD")),
    });

    try {
        await client.connect();
        const reconciler = createRatingReconciler({ client });
        if (userId) {
            const result = await reconciler.reconcileUser(Uuid.fromString(userId), { apply });
            report(result);
            if (result.status === "skipped" || result.status === "failed") process.exitCode = 1;
            return;
        }
        const summary = await reconciler.reconcileAll({
            apply,
            onResult: (result) => result.status !== "ok" && report(result),
        });
        console.info(
            `Users checked: ${summary.users}; ok: ${summary.ok}; ` +
                (apply ? `fixed: ${summary.fixed}; ` : `with a gap (add --yes): ${summary.drift}; `) +
                `skipped: ${summary.skipped}; failed: ${summary.failed}.`,
        );
        if (summary.skipped > 0 || summary.failed > 0) process.exitCode = 1;
    } finally {
        await client.shutdown();
    }
}

main(process.argv.slice(2)).catch((err) => {
    console.error(`reconcile-ratings: ${err.message}`);
    process.exitCode = 1;
});
