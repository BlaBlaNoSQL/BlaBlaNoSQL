// BlaBlaNoSQL: Redis load test of the live positions (issue #41). Sends simulated GPS positions through the same code
// as the API (position.model.js: one EVAL per position) while followers listen to the live channels, then prints one
// Markdown table per step (rate held for --duration seconds) to paste in the documentation.
//
//   npm run load:positions                                                    peak of docs/architecture/analyse-bdd.md
//   npm run load:positions -- --trips 200 --steps 40,80 --duration 10 --followers 2
//
// Options (integers greater than 0): --trips 2000, --interval 5 (seconds between two points of a trip: the nominal rate
// is trips / interval), --steps 400,800,2000 (target positions/s, one step each), --duration 60 (seconds per step),
// --followers 4 (listeners per trip). Exit code 1 if a save failed or if a position key has no valid TTL.
//
// Connection: REDIS_URL of ../.env, the API account. The script uses the redis client of backend/: run `npm ci` in
// backend/ first, and start Redis with docker compose. Only simulated trips (random UUIDs) are written; their keys are
// removed at the end, also on Ctrl+C. Redis memory is read with INFO when the account is allowed to.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { connectRedis, getRedisSubscriber, redisClient } from "../backend/config/redis.js";
import { createPositionModel, POSITION_TTL_SECONDS } from "../backend/models/position.model.js";
import {
    checkTtl,
    createDeliveryCollector,
    describeMemory,
    parseArgs,
    renderStepTable,
    runStep,
    stepFailed,
} from "./lib/positionLoad.js";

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

    await connectRedis();
    const model = createPositionModel(
        () => redisClient,
        () => Date.now(),
        () => getRedisSubscriber(),
    );

    try {
        process.stderr.write(`Subscribing ${options.followers} follower(s) to each of ${options.trips} trip(s).\n`);
        // One distinct listener per follower: Redis would keep a single copy of a shared function
        const subscribeFailures = await inChunks(
            tripIds.flatMap((tripId) => Array.from({ length: options.followers }, () => tripId)),
            async (tripId) => unsubscribers.push(await model.subscribe(tripId, (message) => collector.onMessage(message))),
        );
        if (subscribeFailures.length > 0) throw new Error(`subscribe failed: ${subscribeFailures[0].message}`);

        process.stdout.write(`## Redis position load: ${options.trips} trips, nominal rate ${nominal} positions/s\n\n`);
        const sequences = tripIds.map(() => 0);
        for (const rate of options.steps) {
            if (interrupted) break;
            process.stderr.write(`Step ${rate} positions/s for ${options.duration} s.\n`);
            const result = await runStep({
                model,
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
        failed = (await cleanUp(tripIds, model, unsubscribers)) || failed;
    }
    if (failed) process.exitCode = 1;
    else if (interrupted) process.exitCode = 130;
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
