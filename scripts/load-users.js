// BlaBlaNoSQL: load test of the bases with simulated users (issue #40). Usage, results and limits:
// docs/bases/charge-utilisateurs.md.
//
//   npm run load:users                                     steps of 250, 500, 1000 and 2000 users, 30 s each
//   npm run load:users -- --steps 100,200 --duration 10
//
// Each virtual user loops over a visit: log in (Q2), search with MongoDB (Q11, Redis cache) and with the Cassandra
// fallback (Q10), read a trip (Q7), sometimes book a seat (Q13), list its bookings (Q15), with a think time between
// two requests. The requests go through the code of the API (services and models of ../backend), not through HTTP.
// Then, a race of many users for the last seats of one trip checks that the trip is never overbooked.
//
// Connection: the API accounts of ../.env. It writes generated users and trips (fixed ids, removed at the end) and
// bookings on them: use the Cassandra, MongoDB and Redis of development only.

import cassandra from "cassandra-driver";
import { createHash } from "node:crypto";
import { MongoClient } from "mongodb";
import { cassandraClient, connectCassandra } from "../backend/config/cassandra.js";
import { connectMongodb, mongoDb } from "../backend/config/mongodb.js";
import { connectRedis, redisClient } from "../backend/config/redis.js";
import { userModel } from "../backend/models/user.model.js";
import { bookingService } from "../backend/services/booking.service.js";
import { tripService } from "../backend/services/trip.service.js";
import { parisDayAfter, parisTime } from "../backend/utils/tripKeys.js";
import { AXES, buildBulkTrips, buildRaceTrip, buildUsers, cityName, DAY_OFFSETS } from "./lib/loadFixtures.js";
import { sweepLeftovers } from "./lib/loadSweep.js";
import { createTripSeeder } from "./lib/tripSeeder.js";
import {
    checkRace,
    createRecorder,
    isExpectedRefusal,
    isLoadTrip,
    loadTripId,
    parseArgs,
    RACE_TRIP_ID,
    renderTable,
    runVirtualUsers,
    userEmail,
    userId,
} from "./lib/userLoad.js";
import { shortMessage } from "./lib/positionLoad.js";

/** The target of the project: every request must answer without error up to this number of users. */
const TARGET_USERS = 1000;
const CHUNK = 50;
const CACHE_SECONDS = 60;
const SEARCH_LIMIT = 50;

const INSERT_USER =
    "INSERT INTO users (user_id, email, role, first_name, last_name, created_at) VALUES (?, ?, 'passenger', ?, ?, ?)";
const INSERT_USER_BY_EMAIL =
    "INSERT INTO users_by_email (email, user_id, password_hash, role, status) VALUES (?, ?, ?, 'passenger', 'active')";
const DELETE_USER = "DELETE FROM users WHERE user_id = ?";
const DELETE_USER_BY_EMAIL = "DELETE FROM users_by_email WHERE email = ?";
/** Redis keys of the searches of this script, apart from the `search:*` keys of the API. */
const CACHE_PREFIX = "load-search:";
const SELECT_USER_ID = "SELECT user_id FROM users WHERE user_id = ?";
const SELECT_TRIP_ID = "SELECT trip_id FROM trips WHERE trip_id = ?";
const SELECT_TRIP_SEATS = "SELECT seats_total, seats_left FROM trips WHERE trip_id = ?";
const SELECT_SEAT_ROWS = "SELECT seats, status FROM bookings_by_trip WHERE trip_id = ?";

function requireEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`missing environment variable ${name} (see .env.example)`);
    return value;
}

/** Runs `task` over `items`, CHUNK at a time. Returns the errors, never throws. */
async function inChunks(items, task) {
    const failures = [];
    for (let i = 0; i < items.length; i += CHUNK) {
        const settled = await Promise.allSettled(items.slice(i, i + CHUNK).map(task));
        for (const result of settled) if (result.status === "rejected") failures.push(result.reason);
    }
    return failures;
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];

/**
 * Q11 as docs/bases/requetes.md describes it: MongoDB trips_search (axis, day, price, free seats, not deleted), the
 * result cached in Redis for 60 s under a key that hashes the criteria.
 */
async function searchMongo({ from, to, date, priceMax }) {
    const key = `${CACHE_PREFIX}${createHash("sha1").update(JSON.stringify({ from, to, date, priceMax })).digest("hex")}`;
    const cached = await redisClient.get(key);
    if (cached !== null) return { hit: true, trips: JSON.parse(cached) };
    const filter = {
        "origin.city": from,
        "destination.city": to,
        departureTime: { $gte: parisTime(date, "00:00"), $lt: parisTime(parisDayAfter(parisTime(date, "12:00"), 1), "00:00") },
        status: { $ne: "deleted" },
        price: { $lte: priceMax },
        seatsLeft: { $gte: 1 },
    };
    const documents = await mongoDb
        .collection("trips_search")
        .find(filter)
        .sort({ departureTime: 1 })
        .limit(SEARCH_LIMIT)
        .toArray();
    const trips = documents.map((document) => ({ id: document._id }));
    await redisClient.set(key, JSON.stringify(trips), { EX: CACHE_SECONDS });
    return { hit: false, trips };
}

/** Criteria a user types: an axis of the fixtures, a day that carries trips, a price ceiling. */
function randomCriteria(now) {
    const [from, to] = pick(AXES);
    return {
        from: cityName(from),
        to: cityName(to),
        date: parisDayAfter(now, pick(DAY_OFFSETS)),
        priceMax: pick([15, 20, 25, 30, 35, 40, 50, 60]),
    };
}

/** Times one request and records it. Returns its result, or undefined when it failed. */
async function timed(recorder, operation, request, expected = []) {
    const startedAt = performance.now();
    try {
        const result = await request();
        recorder.record(operation, performance.now() - startedAt, "ok");
        return result;
    } catch (err) {
        const refused = isExpectedRefusal(err, expected);
        recorder.record(operation, performance.now() - startedAt, refused ? "refused" : "error", shortMessage(err));
        return undefined;
    }
}

function createVisit({ recorder, options, now }) {
    return async function visit(user, think) {
        const id = userId(user + 1);
        await timed(recorder, "Q2 login", async () => {
            const login = await userModel.findByEmail(userEmail(user + 1));
            if (!login) throw new Error("test account not found");
        });
        await think();

        const criteria = randomCriteria(now);
        // The operation is named once the answer is known: a cache hit and a MongoDB read are two different costs
        const startedAt = performance.now();
        let found = [];
        try {
            const { hit, trips } = await searchMongo(criteria);
            found = trips;
            recorder.record(hit ? "Q11 search, Redis cache" : "Q11 search, MongoDB", performance.now() - startedAt, "ok");
        } catch (err) {
            recorder.record("Q11 search, MongoDB", performance.now() - startedAt, "error", shortMessage(err));
        }
        await think();

        const fallback = await timed(recorder, "Q10 search, Cassandra", () =>
            tripService.search({ ...criteria, sort: "departureTime" }),
        );
        await think();

        // Only trips of the test are booked: a trip of the demo or of a developer must never be filled by the load
        const candidates = (found.length > 0 ? found : (fallback ?? [])).filter((trip) => isLoadTrip(trip.id));
        const tripId = candidates.length > 0 ? pick(candidates).id : loadTripId(1 + Math.floor(Math.random() * options.trips));
        await timed(recorder, "Q7 trip detail", () => tripService.getById(tripId));
        await think();

        if (Math.random() < options.book) {
            // The only answer expected on purpose: the user already has a seat on this trip (bulk trips never sell out)
            await timed(recorder, "Q13 booking", () => bookingService.book({ tripId, userId: id, seats: 1 }), [
                "ALREADY_BOOKED",
            ]);
            await think();
        }
        await timed(recorder, "Q15 my bookings", () => bookingService.listByUser({ userId: id, limit: 20 }));
        await think();
    };
}

/** Race for the last seats: every user asks for a seat of the same trip at the same instant. */
async function runRace(options, admin) {
    const users = Array.from({ length: options.raceUsers }, (_, i) => userId(i + 1));
    const outcomes = new Map();
    const settled = await Promise.allSettled(
        users.map((id) => bookingService.book({ tripId: RACE_TRIP_ID, userId: id, seats: 1 })),
    );
    let unexpected = 0;
    for (const result of settled) {
        // An AppError carries a status: NO_SEATS_LEFT is the expected refusal, a 503 (too many retries) is a finding;
        // anything else is not an answer of the API at all
        if (result.status === "rejected" && typeof result.reason?.status !== "number") unexpected += 1;
        const label = result.status === "fulfilled" ? "booked" : (result.reason?.code ?? shortMessage(result.reason));
        outcomes.set(label, (outcomes.get(label) ?? 0) + 1);
    }
    const trip = (
        await admin.execute(SELECT_TRIP_SEATS, [RACE_TRIP_ID], {
            prepare: true,
            consistency: cassandra.types.consistencies.serial,
        })
    ).first();
    const rows = (
        await admin.execute(SELECT_SEAT_ROWS, [RACE_TRIP_ID], {
            prepare: true,
            consistency: cassandra.types.consistencies.localQuorum,
        })
    ).rows;
    const state = {
        seatsTotal: trip.seats_total,
        seatsLeft: trip.seats_left,
        confirmedSeats: rows.filter((row) => row.status === "confirmed").reduce((sum, row) => sum + row.seats, 0),
        pendingRows: rows.filter((row) => row.status === "pending").length,
    };
    const problems = checkRace(state);
    if (unexpected > 0) problems.push(`${unexpected} request(s) failed without an answer of the API`);
    if ((outcomes.get("booked") ?? 0) === 0) problems.push("no booking succeeded: the race tested nothing");
    if ((outcomes.get("booked") ?? 0) !== state.confirmedSeats) {
        problems.push(
            `${outcomes.get("booked") ?? 0} bookings answered 201, ${state.confirmedSeats} seats confirmed in Cassandra`,
        );
    }
    return { outcomes, state, problems };
}

/** Redis key that remembers the largest numbers of trips and users any run announced, until its clean-up completes. */
const MARKER_KEY = "load-users:max";
let keepMarker = false;

async function readMarker() {
    const raw = await redisClient.get(MARKER_KEY);
    try {
        const marker = JSON.parse(raw ?? "{}");
        return { trips: Number(marker.trips) || 0, users: Number(marker.users) || 0 };
    } catch {
        return { trips: 0, users: 0 };
    }
}

/**
 * Removes what an interrupted run left above the ids this run uses. A clean-up cut short (second Ctrl+C) leaves the
 * highest ids behind a hole of lower ones already removed, so the sweep goes up to the marker of the largest earlier run
 * instead of stopping at the first empty window; it also keeps going past the marker while it finds rows, in case
 * Redis lost the marker.
 */
async function sweepOldRows({ admin, seeder, userCount, options, marker }) {
    const params = { prepare: true, consistency: cassandra.types.consistencies.localQuorum };
    const present = (query, idOf) => async (numbers) => {
        const rows = await Promise.all(numbers.map((n) => admin.execute(query, [idOf(n)], params)));
        return numbers.filter((_, i) => rows[i].rows.length > 0);
    };
    const trips = await sweepLeftovers({
        from: options.trips + 1,
        upTo: marker.trips,
        exists: present(SELECT_TRIP_ID, loadTripId),
        remove: (numbers) => inChunks(numbers, (n) => seeder.reset([loadTripId(n)])),
    });
    const users = await sweepLeftovers({
        from: userCount + 1,
        upTo: marker.users,
        exists: present(SELECT_USER_ID, userId),
        // The row the sweep reads (users) goes last: an interruption between the two leaves it to find again
        remove: (numbers) =>
            inChunks(numbers, async (n) => {
                await admin.execute(DELETE_USER_BY_EMAIL, [userEmail(n)], params);
                await admin.execute(DELETE_USER, [userId(n)], params);
            }),
    });
    const failures = [...trips.failures, ...users.failures];
    if (failures.length > 0) {
        process.stderr.write(`load-users: ${failures.length} old row(s) not removed: ${shortMessage(failures[0])}\n`);
    }
    return { removed: trips.removed + users.removed, failed: failures.length > 0 };
}

/**
 * Drops the cached searches of the script: they name trips this script deletes, and for 60 s a later run would find
 * them in the cache and fail on "Trip not found". A prefix of its own keeps the real `search:*` keys out of reach.
 */
async function purgeSearchCache() {
    const keys = [];
    for await (const key of redisClient.scanIterator({ MATCH: `${CACHE_PREFIX}*`, COUNT: 500 })) keys.push(...[key].flat());
    if (keys.length > 0) await redisClient.del(keys);
}

async function setUp({ admin, seeder, userCount, options, now }) {
    await purgeSearchCache();
    // Announced before anything is written, so that even a run killed at once leaves the bounds of what it may have left
    const marker = await readMarker();
    const announced = { trips: Math.max(marker.trips, options.trips), users: Math.max(marker.users, userCount) };
    await redisClient.set(MARKER_KEY, JSON.stringify(announced));
    // Kept unless the sweep says it removed everything: a read failing inside it throws before the answer comes back
    keepMarker = true;
    const swept = await sweepOldRows({ admin, seeder, userCount, options, marker });
    if (swept.removed > 0) process.stderr.write(`Removed ${swept.removed} trip(s) or user(s) left by an interrupted run.\n`);
    // What could not be removed stays announced: the next run has to try again
    keepMarker = swept.failed;
    const users = buildUsers(userCount, now);
    const params = { prepare: true, consistency: cassandra.types.consistencies.localQuorum };
    const failures = await inChunks(users, async (user) => {
        await admin.execute(INSERT_USER, [user.user_id, user.email, user.first_name, user.last_name, user.created_at], params);
        await admin.execute(INSERT_USER_BY_EMAIL, [user.email, user.user_id, user.password_hash], params);
    });
    if (failures.length > 0) throw new Error(`${failures.length} user(s) not created: ${shortMessage(failures[0])}`);
    // Starts from nothing: a trip left by an interrupted run would keep its old seats and dates (seed is IF NOT EXISTS)
    await seeder.reset([...Array.from({ length: options.trips }, (_, i) => loadTripId(i + 1)), RACE_TRIP_ID]);
    await seeder.seed([...buildBulkTrips(now, options.trips), buildRaceTrip(now, options.raceSeats)]);
}

async function tearDown({ admin, seeder, options, userCount }) {
    const tripIds = [...Array.from({ length: options.trips }, (_, i) => loadTripId(i + 1)), RACE_TRIP_ID];
    const failures = [];
    // The seeder removes the bookings of a trip, its copies and its MongoDB document; one trip at a time
    // per worker, several workers, as the bookings are the slow part
    for (const failure of await inChunks(tripIds, (id) => seeder.reset([id]))) failures.push(failure);
    const users = Array.from({ length: userCount }, (_, i) => i + 1);
    for (const failure of await inChunks(users, async (n) => {
        const params = { prepare: true, consistency: cassandra.types.consistencies.localQuorum };
        // The row the next sweep reads (users) goes last
        await admin.execute(DELETE_USER_BY_EMAIL, [userEmail(n)], params);
        await admin.execute(DELETE_USER, [userId(n)], params);
    }))
        failures.push(failure);
    if (failures.length > 0) {
        process.stderr.write(`load-users: clean-up incomplete (${failures.length} failure(s)): ${shortMessage(failures[0])}\n`);
    }
    // After the deletions, and apart: Redis down must not skip them nor stop the connections from closing
    await purgeSearchCache().catch((err) =>
        process.stderr.write(`load-users: search cache not purged: ${shortMessage(err)}\n`),
    );
    // The marker goes only when nothing is left behind, here or by the sweep of the start
    if (failures.length === 0 && !keepMarker)
        await redisClient
            .del(MARKER_KEY)
            .catch((err) => process.stderr.write(`load-users: marker not removed: ${shortMessage(err)}\n`));
    return failures.length > 0;
}

async function main(argv) {
    const options = parseArgs(argv);
    let interrupted = false;
    process.on("SIGINT", () => {
        if (interrupted) process.exit(130);
        interrupted = true;
        process.stderr.write("Interrupted: finishing the current step, then cleaning up (Ctrl+C again to quit now).\n");
    });

    const admin = new cassandra.Client({
        contactPoints: requireEnv("CASSANDRA_CONTACT_POINTS").split(","),
        localDataCenter: requireEnv("CASSANDRA_LOCAL_DC"),
        keyspace: requireEnv("CASSANDRA_KEYSPACE"),
        authProvider: new cassandra.auth.PlainTextAuthProvider(requireEnv("CASSANDRA_USER"), requireEnv("CASSANDRA_PASSWORD")),
    });
    const setupMongo = new MongoClient(requireEnv("MONGODB_URI"), { serverSelectionTimeoutMS: 5000 });
    const now = new Date();
    const connected = { admin: false, setupMongo: false, backend: false };
    let fixtures;
    let failed = false;

    try {
        await admin.connect();
        connected.admin = true;
        await setupMongo.connect();
        connected.setupMongo = true;
        await Promise.all([connectCassandra(), connectMongodb(), connectRedis()]);
        connected.backend = true;

        const collection = setupMongo.db(requireEnv("MONGODB_DB")).collection("trips_search");
        // Set before loading, so that a load that stops half way is cleaned up too
        fixtures = {
            seeder: createTripSeeder({ client: admin, collection }),
            userCount: Math.max(...options.steps, options.raceUsers),
        };
        process.stderr.write(`Loading ${options.trips + 1} trips and ${fixtures.userCount} users.\n`);
        await setUp({ admin, ...fixtures, options, now });

        console.log(
            `## User load: ${options.trips} trips, think time ${options.think} ms, ${options.book * 100} % of visits book\n`,
        );
        for (const users of options.steps) {
            if (interrupted) break;
            const recorder = createRecorder();
            process.stderr.write(`Step of ${users} users for ${options.duration} s.\n`);
            const { elapsedMs, iterations, crashed } = await runVirtualUsers({
                users,
                durationMs: options.duration * 1000,
                thinkMs: options.think,
                iteration: createVisit({ recorder, options, now }),
                isStopped: () => interrupted,
            });
            const errors = recorder.totalErrors();
            console.log(`### ${users} users: ${iterations} visits in ${(elapsedMs / 1000).toFixed(1)} s, ${errors} error(s)\n`);
            console.log(`${renderTable(recorder.summary(elapsedMs))}\n`);
            for (const [message, count] of recorder.errors().slice(0, 5)) console.log(`- ${count} × ${message}`);
            // Past the target, errors are what the test looks for (the limit), not a failure of the run
            if (errors > 0 && users <= TARGET_USERS) failed = true;
            if (crashed > 0) {
                console.log(`- ${crashed} visit(s) stopped by an unexpected exception`);
                failed = true;
            }
        }

        if (!interrupted) {
            process.stderr.write(`Race: ${options.raceUsers} users for ${options.raceSeats} seats.\n`);
            const { outcomes, state, problems } = await runRace(options, admin);
            console.log(`\n### Race for the last seats: ${options.raceUsers} users, ${options.raceSeats} seats\n`);
            console.log(`- Answers: ${[...outcomes].map(([label, count]) => `${count} × ${label}`).join(", ")}`);
            console.log(
                `- Trip: seats_left ${state.seatsLeft}, seats confirmed ${state.confirmedSeats}, seats ${state.seatsTotal}`,
            );
            console.log(problems.length === 0 ? "- Overbooking: none" : `- PROBLEM: ${problems.join("; ")}`);
            if (problems.length > 0) failed = true;
        }
    } catch (err) {
        process.stderr.write(`load-users: ${err.message}\n`);
        failed = true;
    } finally {
        if (fixtures) failed = (await tearDown({ admin, ...fixtures, options })) || failed;
        const closing = [];
        if (connected.admin) closing.push(admin.shutdown());
        if (connected.setupMongo) closing.push(setupMongo.close());
        if (connected.backend) closing.push(cassandraClient.shutdown(), redisClient.quit(), mongoDb.client?.close());
        await Promise.allSettled(closing);
    }
    if (failed) process.exitCode = 1;
    else if (interrupted) process.exitCode = 130;
}

main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`load-users: ${err.message}\n`);
    process.exitCode = 1;
});
