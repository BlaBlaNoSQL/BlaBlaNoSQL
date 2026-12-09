import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    aggregateStep,
    buildPosition,
    checkTtl,
    createApiWritePath,
    stepFailed,
    countSends,
    createDeliveryCollector,
    DEFAULT_OPTIONS,
    describeMemory,
    parseArgs,
    parseMemoryInfo,
    percentile,
    planSend,
    renderStepTable,
    runStep,
    shortMessage,
    summarize,
} from "../lib/positionLoad.js";

/** Fake clock: sleeping moves the time forward, nothing really waits. */
function fakeClock(start = Date.parse("2026-12-09T13:30:00Z")) {
    let time = start;
    return { now: () => time, sleep: async (ms) => void (time += ms), advance: (ms) => void (time += ms) };
}

/** Fake position model: `save` answers with `answer(tripId, position, call)`; every call is recorded. */
function fakeModel(answer = () => true) {
    const calls = [];
    return { calls, save: async (tripId, position) => answer(tripId, position, calls.push({ tripId, position })) };
}

const tripIds = ["t0", "t1", "t2", "t3"];

describe("parseArgs", () => {
    it("gives the peak of the load estimation without arguments", () => {
        assert.deepEqual(parseArgs([]), DEFAULT_OPTIONS);
        assert.deepEqual(DEFAULT_OPTIONS, {
            trips: 2000,
            interval: 5,
            steps: [400, 800, 2000],
            duration: 60,
            followers: 4,
            cassandra: false,
        });
    });

    it("reads the options, with a space or an equals sign", () => {
        const options = parseArgs(["--trips", "10", "--steps=5, 20", "--duration", "3", "--followers=1", "--interval", "2"]);
        assert.deepEqual(options, { trips: 10, interval: 2, steps: [5, 20], duration: 3, followers: 1, cassandra: false });
    });

    it("does not change the defaults between two calls", () => {
        parseArgs(["--steps", "1"]).steps.push(2);
        assert.deepEqual(parseArgs([]).steps, [400, 800, 2000]);
    });

    it("refuses an unknown argument", () => {
        assert.throws(() => parseArgs(["--reset"]), /unknown argument --reset/);
        assert.throws(() => parseArgs(["2000"]), /unknown argument 2000/);
        assert.throws(() => parseArgs(["--trip", "3"]), /unknown argument --trip/);
    });

    it("refuses a value that is not an integer greater than 0", () => {
        for (const bad of ["0", "-3", "1.5", "abc", "", "1e3", "0x10"]) {
            assert.throws(() => parseArgs(["--trips", bad]), /invalid value for --trips/, bad);
        }
        assert.throws(() => parseArgs(["--steps", "400,0"]), /invalid value for --steps/);
        assert.throws(() => parseArgs(["--steps", "400,,800"]), /invalid value for --steps/);
    });

    it("refuses an option without a value", () => {
        assert.throws(() => parseArgs(["--duration"]), /missing value for --duration/);
    });
});

describe("schedule", () => {
    it("counts the positions needed to hold a rate", () => {
        assert.equal(countSends(400, 60_000), 24_000);
        assert.equal(countSends(5, 1500), 8);
        assert.equal(countSends(1, 400), 0);
    });

    it("spreads the sends evenly and rotates over the trips", () => {
        assert.deepEqual(planSend(0, 400, 2000), { offsetMs: 0, tripIndex: 0 });
        assert.deepEqual(planSend(1, 400, 2000), { offsetMs: 2.5, tripIndex: 1 });
        assert.deepEqual(planSend(2000, 400, 2000), { offsetMs: 5000, tripIndex: 0 });
    });

    it("makes each trip send every trips/rate seconds", () => {
        const offsets = [0, 1, 2, 3].map((round) => planSend(round * 4 + 2, 8, 4).offsetMs);
        assert.deepEqual(offsets, [250, 750, 1250, 1750]);
        assert.deepEqual(
            offsets.map((_, i) => planSend(i * 4 + 2, 8, 4).tripIndex),
            [2, 2, 2, 2],
        );
    });
});

describe("buildPosition", () => {
    const now = Date.parse("2026-12-09T13:30:00.123Z");

    it("starts near Paris and moves toward Lyon", () => {
        const first = buildPosition(0, 0, now);
        const later = buildPosition(0, 700, now);
        assert.ok(first.lat < 48.86 && first.lat > 48.8);
        assert.ok(later.lat < first.lat && later.lon > first.lon);
        assert.ok(later.lat > 45.764 && later.lon < 4.8357);
    });

    it("writes ts as the ISO 8601 sending instant", () => {
        assert.equal(buildPosition(0, 0, now).ts, "2026-12-09T13:30:00.123Z");
    });

    it("makes progress grow, and stop at 1 at Lyon", () => {
        const progresses = [0, 1, 2, 500].map((n) => buildPosition(0, n, now).progress);
        assert.deepEqual(
            progresses,
            [...progresses].sort((a, b) => a - b),
        );
        const end = buildPosition(0, 5000, now);
        assert.equal(end.progress, 1);
        assert.equal(end.lat, 45.764);
        assert.equal(end.lon, 4.8357);
    });

    it("keeps a plausible speed", () => {
        for (let trip = 0; trip < 50; trip++) {
            for (let n = 0; n < 50; n++) {
                const { speed } = buildPosition(trip, n, now);
                assert.ok(speed >= 80 && speed <= 120, `speed ${speed}`);
            }
        }
    });
});

describe("percentile and summarize", () => {
    it("gives null for an empty list", () => {
        assert.equal(percentile([], 50), null);
        assert.deepEqual(summarize([]), { median: null, p95: null, max: null });
    });

    it("gives the only value of a one-element list for every percentile", () => {
        assert.deepEqual(summarize([7]), { median: 7, p95: 7, max: 7 });
        assert.equal(percentile([7], 0), 7);
    });

    it("uses the nearest rank, whatever the order", () => {
        const values = [10, 1, 5, 3, 2, 9, 4, 8, 7, 6, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11];
        assert.deepEqual(summarize(values), { median: 10, p95: 19, max: 20 });
        assert.deepEqual(values.slice(0, 3), [10, 1, 5], "the input is not sorted in place");
    });
});

describe("shortMessage", () => {
    it("keeps the first line, cut short", () => {
        assert.equal(shortMessage(new Error("first\nsecond")), "first");
        assert.equal(shortMessage(new Error("x".repeat(200))).length, 80);
        assert.equal(shortMessage("plain"), "plain");
        assert.equal(shortMessage(new Error("")), "unknown error");
    });
});

describe("createDeliveryCollector", () => {
    it("measures now minus the ts of each message", () => {
        const clock = fakeClock();
        const collector = createDeliveryCollector(clock.now);
        const message = JSON.stringify(buildPosition(0, 0, clock.now()));
        clock.advance(12);
        collector.onMessage(message);
        assert.deepEqual(collector.snapshot(), { latencies: [12], malformed: 0 });
    });

    it("counts a message it cannot read instead of failing", () => {
        const collector = createDeliveryCollector(() => 0);
        collector.onMessage("not json");
        collector.onMessage(JSON.stringify({ ts: "yesterday" }));
        assert.deepEqual(collector.snapshot(), { latencies: [], malformed: 2 });
    });

    it("never gives a negative latency and starts over on reset", () => {
        const collector = createDeliveryCollector(() => 0);
        collector.onMessage(JSON.stringify({ ts: "2030-01-01T00:00:00Z" }));
        assert.deepEqual(collector.snapshot().latencies, [0]);
        collector.reset();
        assert.deepEqual(collector.snapshot(), { latencies: [], malformed: 0 });
    });
});

describe("aggregateStep", () => {
    const raw = {
        rate: 10,
        trips: 4,
        followers: 2,
        elapsedMs: 2000,
        sent: 20,
        written: 15,
        ignored: 3,
        errors: new Map([
            ["boom", 1],
            ["timeout", 1],
        ]),
        saveLatencies: [1, 2, 3],
        delivery: { latencies: [4, 6], malformed: 1 },
    };

    it("sums the counters and derives the rate and the expected messages", () => {
        const result = aggregateStep(raw);
        assert.equal(result.errors, 2);
        assert.equal(result.achievedRate, 9);
        assert.equal(result.expected, 30);
        assert.equal(result.received, 3);
        assert.deepEqual(result.save, { median: 2, p95: 3, max: 3 });
        assert.deepEqual(result.delivery, { median: 4, p95: 6, max: 6 });
    });

    it("handles a step with no error, no message and no time", () => {
        const result = aggregateStep({
            ...raw,
            elapsedMs: 0,
            written: 0,
            ignored: 0,
            errors: new Map(),
            saveLatencies: [],
            delivery: { latencies: [], malformed: 0 },
        });
        assert.equal(result.errors, 0);
        assert.equal(result.achievedRate, 0);
        assert.equal(result.expected, 0);
        assert.deepEqual(result.save, { median: null, p95: null, max: null });
    });
});

describe("runStep", () => {
    it("sends the positions of the step, evenly, over every trip", async () => {
        const clock = fakeClock();
        const model = fakeModel();
        const started = clock.now();
        const result = await runStep({ model, tripIds, rate: 8, durationMs: 2000, now: clock.now, sleep: clock.sleep });

        assert.equal(result.sent, 16);
        assert.equal(result.written, 16);
        assert.equal(result.errors, 0);
        assert.deepEqual(
            model.calls.slice(0, 5).map((c) => c.tripId),
            ["t0", "t1", "t2", "t3", "t0"],
        );
        const stamps = model.calls.map((c) => Date.parse(c.position.ts) - started);
        assert.deepEqual(stamps.slice(0, 3), [0, 125, 250]);
        assert.ok(
            stamps.every((stamp, i) => i === 0 || stamp > stamps[i - 1]),
            "no burst: instants strictly increase",
        );
        assert.ok(Math.abs(result.achievedRate - 8) < 0.6, `rate ${result.achievedRate}`);
    });

    it("makes ts and progress grow for a trip, also from one step to the next", async () => {
        const clock = fakeClock();
        const model = fakeModel();
        const sequences = tripIds.map(() => 0);
        const args = { model, tripIds, rate: 4, durationMs: 2000, now: clock.now, sleep: clock.sleep, sequences };
        await runStep(args);
        await runStep(args);
        const ofTrip = model.calls.filter((c) => c.tripId === "t1").map((c) => c.position);
        assert.equal(ofTrip.length, 4);
        for (let i = 1; i < ofTrip.length; i++) {
            assert.ok(Date.parse(ofTrip[i].ts) > Date.parse(ofTrip[i - 1].ts));
            assert.ok(ofTrip[i].progress > ofTrip[i - 1].progress);
        }
        assert.deepEqual(
            sequences,
            [2, 2, 2, 2].map((n) => n * 2),
        );
    });

    it("counts a position the model ignores", async () => {
        const model = fakeModel((_tripId, _position, call) => call % 2 === 1);
        const clock = fakeClock();
        const result = await runStep({ model, tripIds, rate: 4, durationMs: 1000, now: clock.now, sleep: clock.sleep });
        assert.deepEqual([result.sent, result.written, result.ignored, result.errors], [4, 2, 2, 0]);
    });

    it("counts a save that rejects, keeps going, and keeps the message short", async () => {
        const model = fakeModel((_tripId, _position, call) => {
            if (call === 2) throw new Error("ECONNRESET\n    at somewhere");
            return true;
        });
        const clock = fakeClock();
        const result = await runStep({ model, tripIds, rate: 4, durationMs: 1000, now: clock.now, sleep: clock.sleep });
        assert.equal(result.sent, 4);
        assert.equal(result.written, 3);
        assert.equal(result.errors, 1);
        assert.deepEqual(result.errorMessages, [["ECONNRESET", 1]]);
        assert.equal(result.save.max !== null, true);
    });

    it("measures the latency of save", async () => {
        const clock = fakeClock();
        const model = { save: async () => (clock.advance(7), true) };
        const result = await runStep({ model, tripIds, rate: 1, durationMs: 1000, now: clock.now, sleep: clock.sleep });
        assert.deepEqual(result.save, { median: 7, p95: 7, max: 7 });
    });

    it("never has more saves in flight than allowed", async () => {
        const clock = fakeClock();
        let inFlight = 0;
        let peak = 0;
        const model = {
            save: async () => {
                peak = Math.max(peak, ++inFlight);
                await new Promise((resolve) => setImmediate(resolve));
                inFlight--;
                return true;
            },
        };
        const result = await runStep({
            model,
            tripIds,
            rate: 1000,
            durationMs: 1000,
            now: clock.now,
            sleep: async () => {},
            maxInFlight: 5,
        });
        assert.equal(result.written, 1000);
        assert.ok(peak <= 5, `peak ${peak}`);
        assert.ok(peak > 1);
    });

    it("compares the messages received with the ones expected (written x followers)", async () => {
        const clock = fakeClock();
        const collector = createDeliveryCollector(clock.now);
        // Each write reaches only one of its two followers after 5 ms: half of the messages are missing
        const model = fakeModel((_tripId, position) => {
            clock.advance(5);
            collector.onMessage(JSON.stringify(position));
            return true;
        });
        const result = await runStep({
            model,
            tripIds,
            rate: 4,
            durationMs: 1000,
            now: clock.now,
            sleep: clock.sleep,
            followers: 2,
            collector,
        });
        assert.equal(result.expected, 8);
        assert.equal(result.received, 4);
        assert.equal(result.delivery.median, 5);
    });

    it("does not count the messages of an earlier step", async () => {
        const clock = fakeClock();
        const collector = createDeliveryCollector(clock.now);
        collector.onMessage(JSON.stringify(buildPosition(0, 0, clock.now())));
        const result = await runStep({
            model: fakeModel(),
            tripIds,
            rate: 1,
            durationMs: 1000,
            now: clock.now,
            sleep: clock.sleep,
            followers: 1,
            collector,
        });
        assert.equal(result.received, 0);
        assert.equal(result.expected, 1);
        assert.deepEqual(result.delivery, { median: null, p95: null, max: null });
    });

    it("stops early once interrupted", async () => {
        const clock = fakeClock();
        const model = fakeModel();
        const result = await runStep({
            model,
            tripIds,
            rate: 10,
            durationMs: 10_000,
            now: clock.now,
            sleep: clock.sleep,
            isStopped: () => model.calls.length >= 3,
        });
        assert.equal(result.sent, 3);
    });

    it("handles a step with nothing to send", async () => {
        const clock = fakeClock();
        const result = await runStep({
            model: fakeModel(),
            tripIds,
            rate: 1,
            durationMs: 100,
            now: clock.now,
            sleep: clock.sleep,
        });
        assert.deepEqual([result.sent, result.errors, result.achievedRate], [0, 0, 0]);
    });
});

describe("memory and TTL", () => {
    const info = "# Memory\r\nused_memory:1\r\nused_memory_human:1.52M\r\nmaxmemory:0\r\nmaxmemory_human:0B\r\n";

    it("reads the memory fields of INFO", () => {
        assert.deepEqual(parseMemoryInfo(info), { used: "1.52M", max: "0B" });
        assert.equal(parseMemoryInfo("# Memory\r\n"), null);
    });

    it("describes the memory, with or without a limit", async () => {
        assert.equal(await describeMemory(async () => info), "1.52M used, limit none");
        assert.equal(
            await describeMemory(async () => info.replace("maxmemory_human:0B", "maxmemory_human:256.00M")),
            "1.52M used, limit 256.00M",
        );
    });

    it("does not fail when the API account is refused INFO", async () => {
        const text = await describeMemory(async () => {
            throw new Error("NOPERM User app has no permissions to run the 'info' command");
        });
        assert.match(text, /not readable with the API account.*docker stats/);
    });

    it("reports another failure, or an unexpected reply, without failing", async () => {
        assert.equal(
            await describeMemory(async () => {
                throw new Error("socket closed");
            }),
            "unreadable (socket closed)",
        );
        assert.match(await describeMemory(async () => "garbage"), /not readable/);
    });

    it("accepts a TTL up to 600 s", async () => {
        assert.deepEqual(await checkTtl(async () => 600), { ok: true, text: "600 s (ok)" });
        assert.equal((await checkTtl(async () => 1)).ok, true);
    });

    it("refuses a missing key, a key without expiry, a too long TTL and a failed read", async () => {
        assert.deepEqual(await checkTtl(async () => -2), { ok: false, text: "key missing" });
        assert.deepEqual(await checkTtl(async () => -1), { ok: false, text: "no expiry" });
        assert.equal((await checkTtl(async () => 601)).ok, false);
        assert.equal((await checkTtl(async () => 30, 20)).ok, false);
        const failed = await checkTtl(async () => {
            throw new Error("down");
        });
        assert.deepEqual(failed, { ok: false, text: "unreadable (down)" });
    });
});

describe("renderStepTable", () => {
    const base = {
        rate: 400,
        trips: 2000,
        followers: 4,
        elapsedMs: 60_000,
        sent: 24_000,
        written: 24_000,
        ignored: 0,
        errors: new Map(),
        saveLatencies: [1.25, 2, 9.5],
        delivery: { latencies: [3, 4], malformed: 0 },
    };

    it("renders a Markdown table with the measures and the extra rows", () => {
        const table = renderStepTable(aggregateStep(base), [["Redis memory", "1.52M used, limit none"]], 60_000);
        const lines = table.split("\n");
        assert.equal(lines[0], "### 400 positions/s for 60 s");
        assert.equal(lines[2], "| Measure | Value |");
        assert.equal(lines[3], "|---|---|");
        assert.ok(table.includes("| Errors | 0 |"));
        assert.ok(table.includes("| Save latency (median / p95 / max) | 2.0 ms / 9.5 ms / 9.5 ms |"));
        assert.ok(table.includes("| Messages received / expected | 2 / 96000 |"));
        assert.ok(table.includes("| Redis memory | 1.52M used, limit none |"));
        assert.ok(
            lines
                .slice(2)
                .filter(Boolean)
                .every((line) => line.startsWith("|")),
        );
    });

    it("shows the errors and writes n/a when nothing was measured", () => {
        const errors = new Map([["ECONNRESET", 3]]);
        const table = renderStepTable(
            aggregateStep({ ...base, errors, saveLatencies: [], delivery: { latencies: [], malformed: 0 } }),
        );
        assert.ok(table.startsWith("### 400 positions/s\n"));
        assert.ok(table.includes("| Errors | 3 (ECONNRESET (x3)) |"));
        assert.ok(table.includes("| Save latency (median / p95 / max) | n/a / n/a / n/a |"));
        assert.ok(table.includes("| Broadcast latency (median / p95) | n/a / n/a |"));
    });
});

describe("stepFailed", () => {
    const ok = { errors: 0, received: 8, expected: 8, malformed: 0 };

    it("passes a step with every message delivered and a key that expires", () => {
        assert.equal(stepFailed(ok, { ok: true }), false);
    });

    it("fails on a save error, a lost message, a malformed message or a key that does not expire", () => {
        assert.equal(stepFailed({ ...ok, errors: 1 }, { ok: true }), true);
        assert.equal(stepFailed({ ...ok, received: 7 }, { ok: true }), true);
        assert.equal(stepFailed({ ...ok, malformed: 1 }, { ok: true }), true);
        assert.equal(stepFailed(ok, { ok: false }), true);
    });

    it("passes an empty step (nothing sent, nothing expected)", () => {
        assert.equal(stepFailed({ errors: 0, received: 0, expected: 0, malformed: 0 }, { ok: true }), false);
    });
});

describe("parseArgs --cassandra", () => {
    it("is off by default and on when present, without a value", () => {
        assert.equal(parseArgs([]).cassandra, false);
        assert.equal(parseArgs(["--cassandra", "--trips", "10"]).cassandra, true);
        assert.equal(parseArgs(["--trips", "10", "--cassandra"]).trips, 10);
    });

    it("refuses a value", () => {
        assert.throws(() => parseArgs(["--cassandra=yes"]), /takes no value/);
    });
});

describe("createApiWritePath", () => {
    const position = { lat: 48.8, lon: 2.3, speed: 90, ts: "2026-12-09T15:00:00.000Z", progress: 0.1 };

    it("writes the history first, then the live position, and times the Cassandra write", async () => {
        const calls = [];
        const times = [];
        let clock = 0;
        const live = { save: async (id, p) => (calls.push(["live", id, p.progress]), true) };
        const history = { saveMany: async (id, points) => ((clock += 4), calls.push(["history", id, points])) };
        const writer = createApiWritePath(
            live,
            history,
            () => clock,
            (ms) => times.push(ms),
        );

        assert.equal(await writer.save("t1", position), true);
        assert.deepEqual(calls, [
            ["history", "t1", [{ lat: 48.8, lon: 2.3, speed: 90, ts: "2026-12-09T15:00:00.000Z" }]],
            ["live", "t1", 0.1],
        ]);
        assert.deepEqual(times, [4]);
    });

    it("stops before Redis when Cassandra fails, like the API", async () => {
        let liveCalled = false;
        const live = { save: async () => (liveCalled = true) };
        const history = { saveMany: async () => Promise.reject(new Error("Cassandra down")) };
        const times = [];
        const writer = createApiWritePath(
            live,
            history,
            () => 0,
            (ms) => times.push(ms),
        );

        await assert.rejects(writer.save("t1", position), /Cassandra down/);
        assert.equal(liveCalled, false);
        assert.deepEqual(times, []);
    });

    it("returns what Redis answers for an older position (ignored)", async () => {
        const writer = createApiWritePath(
            { save: async () => false },
            { saveMany: async () => {} },
            () => 0,
            () => {},
        );
        assert.equal(await writer.save("t1", position), false);
    });
});
