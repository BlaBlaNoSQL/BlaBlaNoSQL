// Logic of the Redis position load test (issue #41), kept free of any Redis import so that it can be tested with a fake
// model and fake clocks. The entry point is ../load-positions.js.

/** Default largest TTL of the current position; the entry point passes POSITION_TTL_SECONDS of the model instead. */
export const MAX_POSITION_TTL_SECONDS = 600;

/** Default option values: the peak of docs/architecture/analyse-bdd.md ("Estimation de la charge"). */
export const DEFAULT_OPTIONS = Object.freeze({
    trips: 2000,
    interval: 5,
    steps: [400, 800, 2000],
    duration: 60,
    followers: 4,
    cassandra: false,
});

/** Saves allowed in flight at once, so that a slow Redis slows the test down instead of filling the memory. */
export const DEFAULT_MAX_IN_FLIGHT = 256;

/** Time left to the Pub/Sub messages still on their way once the last save is answered. */
export const DEFAULT_SETTLE_MS = 1000;

const PARIS = { lat: 48.8566, lon: 2.3522 };
const LYON = { lat: 45.764, lon: 4.8357 };

/** A trip of about 2 h with one point every 5 s ends after this many points (then the position stays at Lyon). */
const POINTS_PER_TRIP = 1440;

const OPTION_NAMES = ["trips", "interval", "steps", "duration", "followers", "cassandra"];

/** Options without a value: present means true. */
const FLAG_NAMES = ["cassandra"];
const POSITIVE_INTEGER = /^[1-9]\d*$/;

/** @param {string} name @param {string} value */
function parsePositiveInteger(name, value) {
    if (!POSITIVE_INTEGER.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error(`invalid value for --${name}: "${value}" (expected an integer greater than 0)`);
    }
    return Number(value);
}

/** @param {string} value Comma separated rates, e.g. "400,800,2000" */
function parseRates(value) {
    return value.split(",").map((part) => parsePositiveInteger("steps", part.trim()));
}

/**
 * Reads the command line arguments, `--name value` or `--name=value`, and refuses anything else.
 * @param {string[]} argv Arguments after the script name
 * @returns {{ trips: number, interval: number, steps: number[], duration: number, followers: number }}
 */
export function parseArgs(argv) {
    const options = { ...DEFAULT_OPTIONS, steps: [...DEFAULT_OPTIONS.steps] };
    for (let i = 0; i < argv.length; i++) {
        const [flag, inlineValue] = argv[i].split(/=(.*)/s);
        const name = flag.startsWith("--") ? flag.slice(2) : "";
        if (!OPTION_NAMES.includes(name))
            throw new Error(`unknown argument ${argv[i]} (accepted: ${OPTION_NAMES.map((n) => `--${n}`).join(", ")})`);
        if (FLAG_NAMES.includes(name)) {
            if (inlineValue !== undefined) throw new Error(`--${name} takes no value`);
            options[name] = true;
            continue;
        }
        const value = inlineValue ?? argv[++i];
        if (value === undefined) throw new Error(`missing value for --${name}`);
        options[name] = name === "steps" ? parseRates(value) : parsePositiveInteger(name, value);
    }
    return options;
}

/**
 * Number of positions to send to hold `rate` positions/s for `durationMs`.
 * @param {number} rate Positions per second
 * @param {number} durationMs
 */
export function countSends(rate, durationMs) {
    return Math.round((rate * durationMs) / 1000);
}

/**
 * Plans the k-th send of a step: sends are evenly spread over the step, and rotate over the trips so that each trip
 * sends one position every `trips / rate` seconds (no burst).
 * @param {number} k Index of the send, from 0
 * @param {number} rate Positions per second, all trips together
 * @param {number} trips Number of simulated trips
 * @returns {{ offsetMs: number, tripIndex: number }} Offset from the start of the step
 */
export function planSend(k, rate, trips) {
    return { offsetMs: (k * 1000) / rate, tripIndex: k % trips };
}

/**
 * The write path of the API for one position (docs/bases/cassandra.md, Q20): the history in Cassandra first
 * (`saveMany` of positionHistory.model.js), then the live position in Redis. A Cassandra failure rejects before Redis,
 * like the API, which answers 503 and lets the simulator send the point again. The Cassandra time is kept apart.
 * @param {{ save: (tripId: string, position: object) => Promise<boolean> }} live position.model.js
 * @param {{ saveMany: (tripId: string, positions: object[]) => Promise<void> }} history positionHistory.model.js
 * @param {() => number} now
 * @param {(ms: number) => void} onHistoryWrite Receives the duration of each Cassandra write that succeeded
 */
export function createApiWritePath(live, history, now, onHistoryWrite) {
    return {
        async save(tripId, position) {
            const { lat, lon, speed, ts } = position;
            const startedAt = now();
            await history.saveMany(tripId, [{ lat, lon, speed, ts }]);
            onHistoryWrite(now() - startedAt);
            return live.save(tripId, position);
        },
    };
}

/**
 * Builds the n-th position of a trip on the straight line Paris -> Lyon. `progress` grows with `sequence`, the speed
 * stays between 80 and 120 km/h.
 * @param {number} tripIndex Index of the trip, to make the speeds differ from one trip to another
 * @param {number} sequence Number of positions the trip already sent (0 for the first one)
 * @param {number} nowMs Instant of sending, written as `ts`
 */
export function buildPosition(tripIndex, sequence, nowMs) {
    const progress = Math.min((sequence + 1) / POINTS_PER_TRIP, 1);
    return {
        lat: Number((PARIS.lat + (LYON.lat - PARIS.lat) * progress).toFixed(6)),
        lon: Number((PARIS.lon + (LYON.lon - PARIS.lon) * progress).toFixed(6)),
        speed: 80 + ((tripIndex * 7 + sequence * 3) % 41),
        ts: new Date(nowMs).toISOString(),
        progress: Number(progress.toFixed(6)),
    };
}

/**
 * Nearest-rank percentile.
 * @param {number[]} values In any order
 * @param {number} p Between 0 and 100
 * @returns {number | null} null for an empty list
 */
export function percentile(values, p) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const rank = Math.max(Math.ceil((p / 100) * sorted.length), 1);
    return sorted[rank - 1];
}

/**
 * @param {number[]} values
 * @returns {{ median: number | null, p95: number | null, max: number | null }} All null for an empty list
 */
export function summarize(values) {
    return { median: percentile(values, 50), p95: percentile(values, 95), max: percentile(values, 100) };
}

/**
 * First line of an error message, cut short: enough to tell the errors apart, never a stack or a connection string.
 * @param {unknown} err
 */
export function shortMessage(err) {
    const message = err instanceof Error ? err.message : String(err);
    return message.split("\n")[0].slice(0, 80) || "unknown error";
}

/**
 * Receives the messages the followers get and measures how late they are. One collector is shared by all the
 * listeners of a step.
 * @param {() => number} now Current time in ms
 */
export function createDeliveryCollector(now) {
    let latencies = [];
    let malformed = 0;
    return {
        /** @param {string} raw Message as published by position.model.js: the position in JSON */
        onMessage(raw) {
            try {
                const sentAt = Date.parse(JSON.parse(raw).ts);
                if (Number.isNaN(sentAt)) malformed++;
                else latencies.push(Math.max(now() - sentAt, 0));
            } catch {
                // A message that is not JSON is counted, not fatal: the report shows it
                malformed++;
            }
        },
        reset() {
            latencies = [];
            malformed = 0;
        },
        snapshot() {
            return { latencies: [...latencies], malformed };
        },
    };
}

/**
 * Turns the raw counters of a step into its result.
 * @param {object} raw
 * @param {number} raw.rate Target positions/s
 * @param {number} raw.trips
 * @param {number} raw.followers
 * @param {number} raw.elapsedMs From the first send to the last answer
 * @param {number} raw.sent
 * @param {number} raw.written
 * @param {number} raw.ignored
 * @param {Map<string, number>} raw.errors Short message -> count
 * @param {number[]} raw.saveLatencies In ms
 * @param {{ latencies: number[], malformed: number }} raw.delivery
 */
export function aggregateStep({ rate, trips, followers, elapsedMs, sent, written, ignored, errors, saveLatencies, delivery }) {
    const errorCount = [...errors.values()].reduce((sum, count) => sum + count, 0);
    return {
        rate,
        trips,
        followers,
        elapsedMs,
        sent,
        written,
        ignored,
        errors: errorCount,
        errorMessages: [...errors.entries()].sort((a, b) => b[1] - a[1]),
        achievedRate: elapsedMs > 0 ? ((written + ignored) * 1000) / elapsedMs : 0,
        save: summarize(saveLatencies),
        expected: written * followers,
        received: delivery.latencies.length + delivery.malformed,
        malformed: delivery.malformed,
        delivery: summarize(delivery.latencies),
    };
}

/**
 * Holds one step: sends positions at `rate`/s for `durationMs` through the model, then waits for the messages still
 * on their way. The model and the clocks are parameters so that a test needs no Redis and no real waiting.
 * @param {object} params
 * @param {{ save: (tripId: string, position: object) => Promise<boolean> }} params.model position.model.js or a double
 * @param {string[]} params.tripIds Simulated trips
 * @param {number} params.rate Target positions/s, all trips together
 * @param {number} params.durationMs
 * @param {() => number} params.now Current time in ms
 * @param {(ms: number) => Promise<void>} params.sleep
 * @param {number} [params.followers] Listeners per trip, to compute the messages expected
 * @param {ReturnType<typeof createDeliveryCollector>} [params.collector] Fed by the listeners; reset at the start
 * @param {number[]} [params.sequences] Positions already sent per trip, kept from one step to the next so that `ts` and
 *   `progress` keep growing (an older position would be ignored by the model)
 * @param {number} [params.maxInFlight]
 * @param {number} [params.settleMs]
 * @param {() => boolean} [params.isStopped] True once the run is interrupted: the step ends early
 */
export async function runStep({
    model,
    tripIds,
    rate,
    durationMs,
    now,
    sleep,
    followers = 0,
    collector,
    sequences = tripIds.map(() => 0),
    maxInFlight = DEFAULT_MAX_IN_FLIGHT,
    settleMs = DEFAULT_SETTLE_MS,
    isStopped = () => false,
}) {
    const tally = { written: 0, ignored: 0, errors: new Map(), saveLatencies: [] };
    const inFlight = new Set();
    const total = countSends(rate, durationMs);
    collector?.reset();

    const startedAt = now();
    let sent = 0;
    for (let k = 0; k < total && !isStopped(); k++) {
        const { offsetMs, tripIndex } = planSend(k, rate, tripIds.length);
        const wait = startedAt + offsetMs - now();
        // Under 1 ms the timer is no more precise than the clock: send now, the next wait will catch up
        if (wait >= 1) await sleep(wait);
        else if (k % 100 === 99) await sleep(0);
        while (inFlight.size >= maxInFlight) await Promise.race(inFlight);

        const sentAt = now();
        const position = buildPosition(tripIndex, sequences[tripIndex]++, sentAt);
        sent++;
        const task = saveOne(model, tripIds[tripIndex], position, now, tally).then(() => inFlight.delete(task));
        inFlight.add(task);
    }
    await Promise.all(inFlight);
    const elapsedMs = now() - startedAt;

    if (followers > 0 && collector && !isStopped()) await sleep(settleMs);
    const delivery = collector ? collector.snapshot() : { latencies: [], malformed: 0 };
    return aggregateStep({ ...tally, rate, trips: tripIds.length, followers, elapsedMs, sent, delivery });
}

/** One save, timed and counted; never rejects, a failure is a counted error. */
async function saveOne(model, tripId, position, now, tally) {
    const startedAt = now();
    try {
        const written = await model.save(tripId, position);
        tally.saveLatencies.push(now() - startedAt);
        if (written) tally.written++;
        else tally.ignored++;
    } catch (err) {
        const message = shortMessage(err);
        tally.errors.set(message, (tally.errors.get(message) ?? 0) + 1);
    }
}

/**
 * Reads the memory fields of an `INFO memory` reply.
 * @param {string} info
 * @returns {{ used: string, max: string } | null} null when the fields are missing
 */
export function parseMemoryInfo(info) {
    const used = /^used_memory_human:(.+)$/m.exec(info)?.[1].trim();
    const max = /^maxmemory_human:(.+)$/m.exec(info)?.[1].trim();
    return used && max ? { used, max } : null;
}

/**
 * Text of the "Redis memory" row. The API account may be refused `INFO` (ACL `-@dangerous`): that is a normal case.
 * @param {() => Promise<string>} readInfo Runs `INFO memory`
 */
export async function describeMemory(readInfo) {
    const unreadable = "not readable with the API account, read `docker stats` instead";
    try {
        const memory = parseMemoryInfo(await readInfo());
        if (!memory) return unreadable;
        return `${memory.used} used, limit ${memory.max === "0B" ? "none" : memory.max}`;
    } catch (err) {
        return /NOPERM/i.test(shortMessage(err)) ? unreadable : `unreadable (${shortMessage(err)})`;
    }
}

/**
 * Tells whether a step failed: a save error, a lost or malformed message, or a position key that does not expire.
 * @param {{ errors: number, received: number, expected: number, malformed: number }} result Output of aggregateStep
 * @param {{ ok: boolean }} ttl Output of checkTtl
 * @returns {boolean}
 */
export function stepFailed(result, ttl) {
    return result.errors > 0 || result.received < result.expected || result.malformed > 0 || !ttl.ok;
}

/**
 * Checks that the current position of a trip expires: without a TTL, a trip that stops sending would stay forever.
 * @param {() => Promise<number>} readTtl Runs `TTL` on a simulated position key
 * @param {number} [maxSeconds] Largest TTL allowed
 * @returns {Promise<{ ok: boolean, text: string }>}
 */
export async function checkTtl(readTtl, maxSeconds = MAX_POSITION_TTL_SECONDS) {
    try {
        const ttl = await readTtl();
        if (ttl === -2) return { ok: false, text: "key missing" };
        if (ttl === -1) return { ok: false, text: "no expiry" };
        if (ttl > maxSeconds) return { ok: false, text: `${ttl} s (more than ${maxSeconds} s)` };
        return { ok: true, text: `${ttl} s (ok)` };
    } catch (err) {
        return { ok: false, text: `unreadable (${shortMessage(err)})` };
    }
}

/** One duration in ms with one decimal, "n/a" when there is none. */
export const formatMs = (value) => (value === null ? "n/a" : `${value.toFixed(1)} ms`);

function formatErrors(result) {
    if (result.errors === 0) return "0";
    const top = result.errorMessages.slice(0, 3).map(([message, count]) => `${message} (x${count})`);
    return `${result.errors} (${top.join("; ")})`;
}

/**
 * Renders a step as a Markdown table (raw figures; docs/bases/charge-positions.md sums them up in French).
 * @param {ReturnType<typeof aggregateStep>} result
 * @param {Array<[string, string]>} [extraRows] More rows (memory, TTL), label and value
 * @param {number} [durationMs] Duration the step was asked to hold, for the title
 */
export function renderStepTable(result, extraRows = [], durationMs) {
    const rows = [
        ["Trips simulated", String(result.trips)],
        ["Followers per trip", String(result.followers)],
        ["Positions sent", String(result.sent)],
        ["Written", String(result.written)],
        ["Ignored (older than the stored one)", String(result.ignored)],
        ["Errors", formatErrors(result)],
        ["Rate obtained", `${result.achievedRate.toFixed(1)} positions/s`],
        ["Save latency (median / p95 / max)", [result.save.median, result.save.p95, result.save.max].map(formatMs).join(" / ")],
        ["Messages received / expected", `${result.received} / ${result.expected}`],
        ["Broadcast latency (median / p95)", [result.delivery.median, result.delivery.p95].map(formatMs).join(" / ")],
        ...extraRows,
    ];
    const title = `### ${result.rate} positions/s${durationMs === undefined ? "" : ` for ${durationMs / 1000} s`}`;
    return [title, "", "| Measure | Value |", "|---|---|", ...rows.map(([label, value]) => `| ${label} | ${value} |`), ""].join(
        "\n",
    );
}
