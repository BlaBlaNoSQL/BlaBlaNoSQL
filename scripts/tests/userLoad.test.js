import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    checkRace,
    createRecorder,
    DEFAULT_OPTIONS,
    formatMs,
    isExpectedRefusal,
    isLoadTrip,
    loadTripId,
    OPERATIONS,
    parseArgs,
    renderTable,
    runVirtualUsers,
    userEmail,
    userId,
} from "../lib/userLoad.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Fake clock: sleeping moves the time forward, nothing really waits. */
function fakeClock(start = 1000) {
    let time = start;
    const sleeps = [];
    return {
        now: () => time,
        sleep: async (ms) => {
            sleeps.push(ms);
            time += ms;
        },
        sleeps,
    };
}

describe("parseArgs", () => {
    it("gives the defaults without arguments", () => {
        assert.deepEqual(parseArgs([]), DEFAULT_OPTIONS);
        assert.deepEqual(DEFAULT_OPTIONS.steps, [250, 500, 1000, 2000]);
    });

    it("does not change the defaults between two calls", () => {
        parseArgs([]).steps.push(1);
        assert.deepEqual(parseArgs([]).steps, [250, 500, 1000, 2000]);
    });

    it("reads a list of steps", () => {
        assert.deepEqual(parseArgs(["--steps", "100,200"]).steps, [100, 200]);
    });

    it("reads a value with a space or an equals sign", () => {
        assert.equal(parseArgs(["--duration=10"]).duration, 10);
        assert.equal(parseArgs(["--duration", "10"]).duration, 10);
    });

    it("reads the other options, including the kebab-case ones", () => {
        const options = parseArgs(["--race-users", "50", "--race-seats=3", "--think", "100", "--trips", "7", "--book", "0.5"]);
        assert.equal(options.raceUsers, 50);
        assert.equal(options.raceSeats, 3);
        assert.equal(options.think, 100);
        assert.equal(options.trips, 7);
        assert.equal(options.book, 0.5);
    });

    it("accepts the bounds of --book", () => {
        assert.equal(parseArgs(["--book", "0"]).book, 0);
        assert.equal(parseArgs(["--book=1"]).book, 1);
    });

    it("refuses an unknown option or argument", () => {
        assert.throws(() => parseArgs(["--nope", "1"]), /unknown option --nope/);
        assert.throws(() => parseArgs(["300"]), /unknown argument 300/);
    });

    it("refuses a missing value", () => {
        assert.throws(() => parseArgs(["--duration"]), /--duration expects a value/);
        assert.throws(() => parseArgs(["--race-users"]), /--race-users expects a value/);
    });

    it("refuses a value that is not a whole number of at least 1", () => {
        for (const bad of ["0", "abc", "-2", "1.5"]) {
            assert.throws(() => parseArgs(["--duration", bad]), /expects a whole number/, bad);
        }
        assert.throws(() => parseArgs(["--steps", "100,0"]), /expects a whole number/);
    });

    it("refuses a --book outside 0 to 1", () => {
        assert.throws(() => parseArgs(["--book", "2"]), /--book expects a number from 0 to 1/);
        assert.throws(() => parseArgs(["--book", "-0.1"]), /--book expects a number from 0 to 1/);
        assert.throws(() => parseArgs(["--book", "abc"]), /--book expects a number from 0 to 1/);
    });
});

describe("fixture ids", () => {
    it("builds valid, distinct uuids", () => {
        assert.match(userId(1), UUID);
        assert.match(loadTripId(1), UUID);
        assert.equal(userId(1).length, 36);
        assert.equal(loadTripId(2000).length, 36);
        assert.notEqual(userId(1), userId(2));
        assert.notEqual(loadTripId(1), loadTripId(2));
        assert.notEqual(userId(1), loadTripId(1));
    });

    it("is stable and pads the number", () => {
        assert.equal(userId(42), "e1000000-0000-4000-8000-000000000042");
        assert.equal(userId(42), userId(42));
        assert.equal(loadTripId(7), "c1000000-0000-4000-8000-000000000007");
    });

    it("builds an email on the reserved domain", () => {
        assert.equal(userEmail(12), "load-user-12@load.test");
        assert.notEqual(userEmail(1), userEmail(11));
    });
});

describe("createRecorder", () => {
    const [LOGIN, , , , TRIP, BOOKING] = OPERATIONS;

    it("gives one empty row per operation, in order", () => {
        const rows = createRecorder().summary(1000);
        assert.deepEqual(
            rows.map((r) => r.operation),
            [...OPERATIONS],
        );
        for (const row of rows) {
            assert.deepEqual(
                { count: row.count, ok: row.ok, refused: row.refused, error: row.error },
                { count: 0, ok: 0, refused: 0, error: 0 },
            );
            assert.equal(row.median, null);
            assert.equal(row.p95, null);
            assert.equal(row.max, null);
        }
    });

    it("counts the outcomes and computes the rate and the latencies", () => {
        const recorder = createRecorder();
        for (const ms of [10, 20, 30, 40]) recorder.record(LOGIN, ms, "ok");
        recorder.record(LOGIN, 100, "refused");
        const row = recorder.summary(2000).find((r) => r.operation === LOGIN);
        assert.equal(row.count, 5);
        assert.equal(row.ok, 4);
        assert.equal(row.refused, 1);
        assert.equal(row.error, 0);
        assert.equal(row.perSecond, 2.5);
        assert.equal(row.median, 30);
        assert.equal(row.p95, 100);
        assert.equal(row.max, 100);
    });

    it("does not count an error in the latencies", () => {
        const recorder = createRecorder();
        recorder.record(BOOKING, 5, "ok");
        recorder.record(BOOKING, 9000, "error", "timeout");
        const row = recorder.summary(1000).find((r) => r.operation === BOOKING);
        assert.equal(row.count, 2);
        assert.equal(row.error, 1);
        assert.equal(row.max, 5);
        assert.equal(row.median, 5);
    });

    it("has no latency when every request is an error", () => {
        const recorder = createRecorder();
        recorder.record(TRIP, 9000, "error", "timeout");
        const row = recorder.summary(1000).find((r) => r.operation === TRIP);
        assert.equal(row.count, 1);
        assert.equal(row.median, null);
        assert.equal(row.max, null);
    });

    it("gives a rate of 0 when no time elapsed", () => {
        const recorder = createRecorder();
        recorder.record(LOGIN, 1, "ok");
        assert.equal(recorder.summary(0).find((r) => r.operation === LOGIN).perSecond, 0);
    });

    it("refuses an unknown operation", () => {
        assert.throws(() => createRecorder().record("Q99 nothing", 1, "ok"), /unknown operation Q99 nothing/);
    });

    it("lists the errors by decreasing frequency and sums them", () => {
        const recorder = createRecorder();
        recorder.record(LOGIN, 1, "error", "rare");
        recorder.record(BOOKING, 1, "error", "common");
        recorder.record(BOOKING, 1, "error", "common");
        recorder.record(BOOKING, 1, "error", "common");
        recorder.record(TRIP, 1, "error", "middle");
        recorder.record(TRIP, 1, "error", "middle");
        recorder.record(TRIP, 1, "ok");
        assert.deepEqual(recorder.errors(), [
            [`${BOOKING}: common`, 3],
            [`${TRIP}: middle`, 2],
            [`${LOGIN}: rare`, 1],
        ]);
        assert.equal(recorder.totalErrors(), 6);
    });

    it("has no error at first", () => {
        const recorder = createRecorder();
        assert.deepEqual(recorder.errors(), []);
        assert.equal(recorder.totalErrors(), 0);
    });

    it("does not count a refusal as an error", () => {
        const recorder = createRecorder();
        recorder.record(BOOKING, 3, "refused");
        assert.equal(recorder.totalErrors(), 0);
        assert.deepEqual(recorder.errors(), []);
    });
});

describe("formatMs", () => {
    it("gives n/a for null", () => {
        assert.equal(formatMs(null), "n/a");
    });

    it("keeps one decimal below 10 ms", () => {
        assert.equal(formatMs(3.456), "3.5 ms");
        assert.equal(formatMs(0), "0.0 ms");
    });

    it("rounds from 10 ms", () => {
        assert.equal(formatMs(10), "10 ms");
        assert.equal(formatMs(123.6), "124 ms");
    });
});

describe("renderTable", () => {
    it("lists only the operations with at least one request", () => {
        const recorder = createRecorder();
        recorder.record(OPERATIONS[0], 12, "ok");
        recorder.record(OPERATIONS[5], 4, "refused");
        const lines = renderTable(recorder.summary(1000)).split("\n");
        assert.equal(lines.length, 4);
        assert.match(lines[0], /^\| Request \|/);
        assert.match(lines[1], /^\|---/);
        assert.ok(lines[2].startsWith(`| ${OPERATIONS[0]} | 1 | 1 | 0 | 0 | 1.0/s | 12 ms | 12 ms | 12 ms |`));
        assert.ok(lines[3].startsWith(`| ${OPERATIONS[5]} | 1 | 0 | 1 | 0 | 1.0/s | 4.0 ms |`));
    });

    it("keeps only the header when nothing was recorded", () => {
        assert.equal(renderTable(createRecorder().summary(1000)).split("\n").length, 2);
    });
});

describe("isLoadTrip", () => {
    it("recognises the ids of the trips of the test, and only them", () => {
        assert.equal(isLoadTrip(loadTripId(1)), true);
        assert.equal(isLoadTrip(loadTripId(120)), true);
        assert.equal(isLoadTrip("d1000000-0000-4000-8000-000000000001"), false);
        assert.equal(isLoadTrip(crypto.randomUUID()), false);
    });
});

describe("isExpectedRefusal", () => {
    it("accepts only the error codes the request is expected to meet", () => {
        assert.equal(isExpectedRefusal({ code: "ALREADY_BOOKED" }, ["ALREADY_BOOKED"]), true);
        assert.equal(isExpectedRefusal({ code: "NO_SEATS_LEFT" }, ["ALREADY_BOOKED"]), false);
        assert.equal(isExpectedRefusal({ code: "TRIP_NOT_FOUND" }, ["ALREADY_BOOKED", "NO_SEATS_LEFT"]), false);
    });

    it("refuses everything when no code is expected", () => {
        assert.equal(isExpectedRefusal({ code: "ALREADY_BOOKED" }, []), false);
    });

    it("does not accept something that is not an error carrying a code", () => {
        assert.equal(isExpectedRefusal(new Error("boom"), ["ALREADY_BOOKED"]), false);
        assert.equal(isExpectedRefusal({ status: 409 }, ["ALREADY_BOOKED"]), false);
        assert.equal(isExpectedRefusal({ code: 409 }, ["ALREADY_BOOKED"]), false);
        assert.equal(isExpectedRefusal(null, ["ALREADY_BOOKED"]), false);
        assert.equal(isExpectedRefusal(undefined, ["ALREADY_BOOKED"]), false);
        assert.equal(isExpectedRefusal("ALREADY_BOOKED", ["ALREADY_BOOKED"]), false);
    });
});

describe("runVirtualUsers", () => {
    it("makes every user loop until the deadline", async () => {
        const clock = fakeClock();
        const perUser = new Map();
        const result = await runVirtualUsers({
            users: 3,
            durationMs: 1000,
            thinkMs: 100,
            now: clock.now,
            sleep: clock.sleep,
            random: () => 0.5,
            iteration: async (user, think) => {
                perUser.set(user, (perUser.get(user) ?? 0) + 1);
                await think();
            },
        });
        assert.deepEqual([...perUser.keys()].sort(), [0, 1, 2]);
        for (const count of perUser.values()) assert.ok(count > 1, "each user loops several times");
        assert.equal(
            result.iterations,
            [...perUser.values()].reduce((a, b) => a + b, 0),
        );
        assert.equal(result.crashed, 0);
        assert.ok(result.elapsedMs >= 1000);
    });

    it("never starts an iteration after the deadline", async () => {
        const clock = fakeClock(0);
        const starts = [];
        await runVirtualUsers({
            users: 2,
            durationMs: 500,
            thinkMs: 100,
            now: clock.now,
            sleep: clock.sleep,
            random: () => 0.5,
            iteration: async (_user, think) => {
                starts.push(clock.now());
                await think();
            },
        });
        assert.ok(starts.length > 0);
        for (const start of starts) assert.ok(start < 500, `started at ${start}`);
    });

    it("runs no iteration when the duration is already over", async () => {
        const clock = fakeClock();
        let calls = 0;
        const result = await runVirtualUsers({
            users: 2,
            durationMs: 0,
            thinkMs: 10,
            now: clock.now,
            sleep: clock.sleep,
            random: () => 0.5,
            iteration: async () => void (calls += 1),
        });
        assert.equal(calls, 0);
        assert.equal(result.iterations, 0);
    });

    it("counts an iteration that throws as crashed, without stopping the loop of the user", async () => {
        const clock = fakeClock();
        let calls = 0;
        const result = await runVirtualUsers({
            users: 1,
            durationMs: 1000,
            thinkMs: 100,
            now: clock.now,
            sleep: clock.sleep,
            random: () => 0.5,
            iteration: async (_user, think) => {
                calls += 1;
                await think();
                if (calls % 2 === 1) throw new Error("boom");
            },
        });
        assert.ok(calls > 2);
        assert.equal(result.crashed + result.iterations, calls);
        assert.equal(result.crashed, Math.ceil(calls / 2));
        assert.equal(result.iterations, Math.floor(calls / 2));
    });

    it("keeps the think time between 50 % and 150 % of thinkMs", async () => {
        const clock = fakeClock();
        const thinks = [];
        const values = [0, 0.25, 0.5, 0.75, 0.999];
        let n = 0;
        await runVirtualUsers({
            users: 2,
            durationMs: 3000,
            thinkMs: 200,
            now: clock.now,
            sleep: clock.sleep,
            random: () => values[n++ % values.length],
            iteration: async (_user, think) => {
                const before = clock.sleeps.length;
                await think();
                thinks.push(clock.sleeps[before]);
            },
        });
        assert.ok(thinks.length > 5);
        for (const ms of thinks) assert.ok(ms >= 100 && ms <= 300, `think time ${ms}`);
        assert.ok(Math.min(...thinks) < Math.max(...thinks));
    });

    it("spreads the start of the users over one think time", async () => {
        const clock = fakeClock();
        await runVirtualUsers({
            users: 3,
            durationMs: 1,
            thinkMs: 400,
            now: clock.now,
            sleep: clock.sleep,
            random: () => 0.25,
            iteration: async () => {},
        });
        assert.deepEqual(clock.sleeps.slice(0, 3), [100, 100, 100]);
    });
});

describe("checkRace", () => {
    it("finds nothing in a clean race", () => {
        assert.deepEqual(checkRace({ seatsTotal: 5, seatsLeft: 0, confirmedSeats: 5, pendingRows: 0 }), []);
        assert.deepEqual(checkRace({ seatsTotal: 5, seatsLeft: 5, confirmedSeats: 0, pendingRows: 0 }), []);
    });

    it("reports a negative seats_left", () => {
        const problems = checkRace({ seatsTotal: 5, seatsLeft: -1, confirmedSeats: 6, pendingRows: 0 });
        assert.ok(problems.some((p) => /seats_left is negative \(-1\)/.test(p)));
    });

    it("reports more bookings than seats", () => {
        const problems = checkRace({ seatsTotal: 5, seatsLeft: 0, confirmedSeats: 7, pendingRows: 0 });
        assert.ok(problems.some((p) => /7 seats booked for 5 seats/.test(p)));
    });

    it("reports a sum that does not match the seats of the trip", () => {
        const problems = checkRace({ seatsTotal: 5, seatsLeft: 2, confirmedSeats: 2, pendingRows: 0 });
        assert.equal(problems.length, 1);
        assert.match(problems[0], /seats_left 2 \+ booked 2 ≠ seats 5/);
    });

    it("reports bookings left pending", () => {
        const problems = checkRace({ seatsTotal: 5, seatsLeft: 0, confirmedSeats: 5, pendingRows: 2 });
        assert.deepEqual(problems, ["2 booking(s) left pending"]);
    });

    it("reports several problems at once", () => {
        const problems = checkRace({ seatsTotal: 2, seatsLeft: -1, confirmedSeats: 3, pendingRows: 1 });
        assert.equal(problems.length, 3);
    });
});
