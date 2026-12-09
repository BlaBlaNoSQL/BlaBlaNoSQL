// BlaBlaNoSQL: load test of the live positions (issue #41). Sends simulated GPS positions through the same code as the
// API (position.model.js: one EVAL per position; with --cassandra, positionHistory.model.js first, as Q20 does) while
// followers listen to the live channels, then prints one Markdown table per step (rate held for --duration seconds).
//
//   npm run load:positions                                                    peak of docs/architecture/analyse-bdd.md
//   npm run load:positions -- --trips 200 --steps 40,80 --duration 10 --followers 2
//   npm run load:positions -- --cassandra                                    history in Cassandra, then Redis
//
// Options (integers greater than 0): --trips 2000, --interval 5 (seconds between two points of a trip: the nominal rate
// is trips / interval), --steps 400,800,2000 (target positions/s, one step each), --duration 60 (seconds per step),
// --followers 4 (listeners per trip); --cassandra (no value) also writes each point to positions_by_trip first.
// Exit code 1 if a save failed, a message was lost or a position key has no valid TTL.
//
// Connection: REDIS_URL of ../.env, and the CASSANDRA_* API account with --cassandra. The script uses the clients of
// backend/: run `npm ci` in backend/ first, and start the databases with docker compose. Only simulated trips (random
// UUIDs) are written; their keys and history partitions are removed at the end, also on Ctrl+C. Redis memory is read
// with INFO when the account is allowed to.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { cassandraClient, connectCassandra } from "../backend/config/cassandra.js";
import { connectRedis, getRedisSubscriber, redisClient } from "../backend/config/redis.js";
import { createPositionModel, POSITION_TTL_SECONDS } from "../backend/models/position.model.js";
import { createPositionHistoryModel } from "../backend/models/positionHistory.model.js";
import {
    checkTtl,
    createApiWritePath,
    createDeliveryCollector,
    describeMemory,
    formatMs,
    parseArgs,
    renderStepTable,
    runStep,
    stepFailed,
    summarize,
} from "./lib/positionLoad.js";

const DELETE_HISTORY_DAY = "DELETE FROM positions_by_trip WHERE trip_id = ? AND day = ?";
const DAY_MS = 24 * 60 * 60 * 1000;

const CHUNK = 100;

/** Runs `task` on the items, `CHUNK` at a time, so that thousands of commands do not all start at once. */
async function inChunks(items, task) {
    const failures = [];
    for (let i = 0; i < items.length; i += CHUNK) {
        const results = await Promise.allSettled(items.slice(i, i + CHUNK).map(task));
        for (const result of results) if (result.status === "rejected") failures.push(result.reason);
    }
    return failures;
}

/** Same expression as the key of position.model.js; the ids are UUIDs generated here. */
const positionKey = (tripId) => `{trip:${tripId}}:pos`;

async function main(argv) {
    const options = parseArgs(argv);
    const nominal = options.trips / options.interval;
    let interrupted = false;
    let failed = false;
    const unsubscribers = [];
    const tripIds = Array.from({ length: options.trips }, () => randomUUID());
    const collector = createDeliveryCollector(() => Date.now());

    process.on("SIGINT", () => {
        // A second Ctrl+C skips the clean-up: the simulated trips stay on the live map until purgeStale removes them
        if (interrupted) process.exit(130);
        interrupted = true;
        process.stderr.write(
            "Interrupted: finishing the current send, then cleaning up (Ctrl+C again to quit now, leaving the trips on the map).\n",
        );
    });

    const model = createPositionModel(
        () => redisClient,
        () => Date.now(),
        () => getRedisSubscriber(),
    );
    // With --cassandra, each save follows the API path: history first, then live; the Cassandra times are kept apart
    let historyLatencies = [];
    let writer = model;
    const startedAt = Date.now();
    // What is open, so that a failed connection leaves nothing running and the clean-up only touches what exists
    const connected = { redis: false, cassandra: false };

    try {
        await connectRedis();
        connected.redis = true;
        if (options.cassandra) {
            await connectCassandra();
            connected.cassandra = true;
            const history = createPositionHistoryModel(() => cassandraClient);
            writer = createApiWritePath(
                model,
                history,
                () => Date.now(),
                (ms) => historyLatencies.push(ms),
            );
        }
        process.stderr.write(`Subscribing ${options.followers} follower(s) to each of ${options.trips} trip(s).\n`);
        // One distinct listener per follower: Redis would keep a single copy of a shared function
        const subscribeFailures = await inChunks(
            tripIds.flatMap((tripId) => Array.from({ length: options.followers }, () => tripId)),
            async (tripId) => unsubscribers.push(await model.subscribe(tripId, (message) => collector.onMessage(message))),
        );
        if (subscribeFailures.length > 0) throw new Error(`subscribe failed: ${subscribeFailures[0].message}`);

        const stores = options.cassandra ? "Cassandra then Redis" : "Redis";
        process.stdout.write(`## Position load (${stores}): ${options.trips} trips, nominal rate ${nominal} positions/s\n\n`);
        const sequences = tripIds.map(() => 0);
        for (const rate of options.steps) {
            if (interrupted) break;
            process.stderr.write(`Step ${rate} positions/s for ${options.duration} s.\n`);
            historyLatencies = [];
            const result = await runStep({
                model: writer,
                tripIds,
                rate,
                durationMs: options.duration * 1000,
                now: () => Date.now(),
                sleep,
                followers: options.followers,
                collector,
                sequences,
                isStopped: () => interrupted,
            });
            const memory = await describeMemory(() => redisClient.info("memory"));
            const ttl = await checkTtl(() => redisClient.ttl(positionKey(tripIds[0])), POSITION_TTL_SECONDS);
            process.stdout.write(
                `${renderStepTable(
                    result,
                    [
                        ...(options.cassandra
                            ? [["Cassandra write latency (median / p95 / max)", cassandraTimes(historyLatencies)]]
                            : []),
                        ["Redis memory", memory],
                        ["TTL of a position key", ttl.text],
                    ],
                    options.duration * 1000,
                )}\n`,
            );
            if (stepFailed(result, ttl)) failed = true;
        }
    } catch (err) {
        process.stderr.write(`load-positions: ${err.message}\n`);
        failed = true;
    } finally {
        if (connected.cassandra) failed = (await cleanUpHistory(tripIds, startedAt)) || failed;
        // A connect that failed may leave the driver half open
        else if (options.cassandra) await cassandraClient?.shutdown().catch(() => {});
        if (connected.redis) failed = (await cleanUp(tripIds, model, unsubscribers)) || failed;
    }
    if (failed) process.exitCode = 1;
    else if (interrupted) process.exitCode = 130;
}

function cassandraTimes(latencies) {
    const { median, p95, max } = summarize(latencies);
    return [median, p95, max].map(formatMs).join(" / ");
}

/**
 * Deletes the history partitions of the simulated trips: one per trip and UTC day the run covered.
 * Returns true if a part of it failed (reported on stderr).
 */
async function cleanUpHistory(tripIds, startedAt) {
    const days = [];
    for (let day = Math.floor(startedAt / DAY_MS); day <= Math.floor(Date.now() / DAY_MS); day++) {
        days.push(new Date(day * DAY_MS).toISOString().slice(0, 10));
    }
    // Plain strings: the driver of scripts/ is another copy than the one of backend/, whose types it would refuse
    const keys = tripIds.flatMap((tripId) => days.map((day) => [tripId, day]));
    const failures = await inChunks(keys, (params) => cassandraClient.execute(DELETE_HISTORY_DAY, params, { prepare: true }));
    await cassandraClient.shutdown().catch((err) => failures.push(err));
    if (failures.length > 0)
        process.stderr.write(
            `load-positions: history cleanup incomplete (${failures.length} failure(s)): ${failures[0].message}\n`,
        );
    return failures.length > 0;
}

/** Removes everything the run created. Returns true if a part of it failed (reported on stderr). */
async function cleanUp(tripIds, model, unsubscribers) {
    const failures = [
        ...(await inChunks(unsubscribers, (unsubscribe) => unsubscribe())),
        ...(await inChunks(tripIds, (tripId) => model.removeFromLive(tripId))),
        ...(await inChunks(tripIds, (tripId) => redisClient.del(positionKey(tripId)))),
    ];
    const subscriber = await getRedisSubscriber().catch((err) => {
        failures.push(err);
        return null;
    });
    const closed = await Promise.allSettled([redisClient.quit(), subscriber?.quit()]);
    for (const result of closed) if (result.status === "rejected") failures.push(result.reason);
    if (failures.length > 0)
        process.stderr.write(`load-positions: cleanup incomplete (${failures.length} failure(s)): ${failures[0].message}\n`);
    return failures.length > 0;
}

main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`load-positions: ${err.message}\n`);
    process.exitCode = 1;
});
