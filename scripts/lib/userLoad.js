// Pure parts of scripts/load-users.js (issue #40): options, ids of the generated fixtures, and the measures of every
// request. No database access here, so that all of it is tested without one.

import { percentile } from "./positionLoad.js";

/** Requests of the scenario, in the order a user goes through them (docs/bases/requetes.md). */
export const OPERATIONS = Object.freeze([
    "Q2 login",
    "Q11 search, Redis cache",
    "Q11 search, MongoDB",
    "Q10 search, Cassandra",
    "Q7 trip detail",
    "Q13 booking",
    "Q15 my bookings",
]);

export const DEFAULT_OPTIONS = Object.freeze({
    steps: [250, 500, 1000, 2000],
    duration: 30,
    think: 500,
    trips: 120,
    book: 0.3,
    raceUsers: 300,
    raceSeats: 5,
});

const OPTION_NAMES = ["steps", "duration", "think", "trips", "book", "raceUsers", "raceSeats"];
const KEBAB = { "race-users": "raceUsers", "race-seats": "raceSeats" };

const toPositiveInt = (name, text) => {
    if (!/^\d+$/.test(text) || Number(text) < 1) throw new Error(`--${name} expects a whole number ≥ 1, got "${text}"`);
    return Number(text);
};

/**
 * Reads the command line: `--name value` or `--name=value`.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
    const options = { ...DEFAULT_OPTIONS, steps: [...DEFAULT_OPTIONS.steps] };
    for (let i = 0; i < argv.length; i++) {
        const match = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]);
        if (!match) throw new Error(`unknown argument ${argv[i]}`);
        const name = KEBAB[match[1]] ?? match[1];
        if (!OPTION_NAMES.includes(name)) throw new Error(`unknown option --${match[1]}`);
        const value = match[2] ?? argv[++i];
        if (value === undefined) throw new Error(`--${match[1]} expects a value`);
        if (name === "steps") options.steps = value.split(",").map((step) => toPositiveInt(name, step));
        else if (name === "book") {
            const probability = Number(value);
            if (!(probability >= 0 && probability <= 1)) throw new Error(`--book expects a number from 0 to 1, got "${value}"`);
            options.book = probability;
        } else options[name] = toPositiveInt(name, value);
    }
    return options;
}

/** Fixed ids: loading again finds the same fixtures, and the clean-up only ever removes these. */
export const userId = (n) => `e1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const loadTripId = (n) => `c1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** True for a trip created by the test: the scenario books no other trip, whatever a search finds. */
export const isLoadTrip = (tripId) => tripId.startsWith("c1000000-0000-4000-8000-");
export const RACE_TRIP_ID = "c2000000-0000-4000-8000-000000000001";
/** Reserved domain: no real mailbox. */
export const userEmail = (n) => `load-user-${n}@load.test`;

/**
 * Collects the duration and the outcome of every request, by request.
 * Outcomes: `ok`; `refused` for an answer the API gives on purpose (409, 404, 403: already booked, not enough seats…);
 * `error` for anything else (timeout, driver or server error), the only kind that fails the run.
 */
export function createRecorder() {
    const byOperation = new Map(OPERATIONS.map((name) => [name, { times: [], ok: 0, refused: 0, error: 0 }]));
    const errors = new Map();
    return {
        /** @param {string} operation One of OPERATIONS @param {number} ms @param {"ok" | "refused" | "error"} outcome */
        record(operation, ms, outcome, detail) {
            const entry = byOperation.get(operation);
            if (!entry) throw new Error(`unknown operation ${operation}`);
            entry[outcome] += 1;
            if (outcome !== "error") entry.times.push(ms);
            else errors.set(`${operation}: ${detail}`, (errors.get(`${operation}: ${detail}`) ?? 0) + 1);
        },
        /** Latencies are those of the requests answered, an error has no meaningful one. */
        summary(elapsedMs) {
            return OPERATIONS.map((operation) => {
                const { times, ok, refused, error } = byOperation.get(operation);
                const count = ok + refused + error;
                return {
                    operation,
                    count,
                    ok,
                    refused,
                    error,
                    perSecond: elapsedMs > 0 ? (count / elapsedMs) * 1000 : 0,
                    median: percentile(times, 50),
                    p95: percentile(times, 95),
                    max: percentile(times, 100),
                };
            });
        },
        errors: () => [...errors.entries()].sort((a, b) => b[1] - a[1]),
        totalErrors: () => [...byOperation.values()].reduce((sum, { error }) => sum + error, 0),
    };
}

/** @param {number | null} value @returns {string} */
export const formatMs = (value) => (value === null ? "n/a" : value < 10 ? `${value.toFixed(1)} ms` : `${Math.round(value)} ms`);

/**
 * Markdown table of a step.
 * @param {ReturnType<ReturnType<typeof createRecorder>["summary"]>} rows
 */
export function renderTable(rows) {
    const lines = [
        "| Request | Count | OK | Refused | Errors | Rate | Median | p95 | Max |",
        "|---|---|---|---|---|---|---|---|---|",
    ];
    for (const row of rows.filter((r) => r.count > 0)) {
        lines.push(
            `| ${row.operation} | ${row.count} | ${row.ok} | ${row.refused} | ${row.error} | ${row.perSecond.toFixed(1)}/s | ` +
                `${formatMs(row.median)} | ${formatMs(row.p95)} | ${formatMs(row.max)} |`,
        );
    }
    return lines.join("\n");
}

/**
 * A refusal the API answers on purpose, named by its error code (AppError.code): only the ones the request is expected
 * to meet. Any other answer, a 404 on a trip that must exist included, is an error of the run.
 * @param {unknown} err
 * @param {readonly string[]} codes
 */
export const isExpectedRefusal = (err, codes) =>
    typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" && codes.includes(err.code);

/**
 * Runs `users` virtual users for `durationMs`. Each loops over `iteration(userIndex)` until the deadline, waiting a
 * random think time (50 % to 150 % of `think`) between two requests, as a person does.
 * @param {{ users: number, durationMs: number, iteration: (user: number, think: () => Promise<void>) => Promise<void>,
 *   thinkMs: number, now?: () => number, sleep?: (ms: number) => Promise<void>, random?: () => number,
 *   isStopped?: () => boolean }} params  `isStopped` ends every loop early (Ctrl+C)
 * @returns {Promise<{ elapsedMs: number, iterations: number, crashed: number }>}
 */
export async function runVirtualUsers({
    users,
    durationMs,
    iteration,
    thinkMs,
    now = () => performance.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
    isStopped = () => false,
}) {
    const startedAt = now();
    const deadline = startedAt + durationMs;
    let iterations = 0;
    let crashed = 0;
    const think = () => sleep(thinkMs * (0.5 + random()));
    await Promise.all(
        Array.from({ length: users }, async (_, user) => {
            // Starts spread over one think time, so that the users do not all fire the same request at the same instant
            await sleep(random() * thinkMs);
            while (now() < deadline && !isStopped()) {
                try {
                    await iteration(user, think);
                    iterations += 1;
                } catch {
                    // iteration records its own errors; this only keeps one failing user from ending its loop
                    crashed += 1;
                }
            }
        }),
    );
    return { elapsedMs: now() - startedAt, iterations, crashed };
}

/**
 * Verdict of the race for the last seats: never more bookings than seats, `seats_left` never negative, and the seats
 * left plus the seats booked equal the seats of the trip.
 * @param {{ seatsTotal: number, seatsLeft: number, confirmedSeats: number, pendingRows: number }} state Read in Cassandra
 * @returns {string[]} Problems found, empty when the race is clean
 */
export function checkRace({ seatsTotal, seatsLeft, confirmedSeats, pendingRows }) {
    const problems = [];
    if (seatsLeft < 0) problems.push(`seats_left is negative (${seatsLeft})`);
    if (confirmedSeats > seatsTotal) problems.push(`${confirmedSeats} seats booked for ${seatsTotal} seats`);
    if (seatsLeft + confirmedSeats !== seatsTotal) {
        problems.push(`seats_left ${seatsLeft} + booked ${confirmedSeats} ≠ seats ${seatsTotal}`);
    }
    if (pendingRows > 0) problems.push(`${pendingRows} booking(s) left pending`);
    return problems;
}
