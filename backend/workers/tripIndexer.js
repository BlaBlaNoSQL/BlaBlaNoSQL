// BlaBlaNoSQL: trip-indexer consumer (issue #18), a process of its own next to the API. It reads the events of
// events:trips (Redis) and keeps the MongoDB search copy trips_search in line with Cassandra.
// Usage and behaviour: docs/bases/mongodb.md, "Le consommateur trip-indexer".
//
//   npm run indexer    (from backend/, with ../.env)
//
// Connection: the API accounts of ../.env (REDIS_URL, MONGODB_URI, MONGODB_DB). Stops cleanly on Ctrl+C (SIGINT) or
// SIGTERM, after the current batch.

import { hostname } from "node:os";
import { connectMongodb } from "../config/mongodb.js";
import { connectRedis, redisClient } from "../config/redis.js";
import { createTripEventReader } from "../models/tripEvent.model.js";
import { createTripIndexer } from "../services/tripIndexer.service.js";

// Same name after a restart on the same machine: the consumer finds its pending entries again.
const consumer = `trip-indexer-${hostname()}`;

async function main() {
    await connectRedis();
    await connectMongodb();

    const stop = new AbortController();
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop.abort());

    console.info(`trip-indexer: consumer ${consumer} started`);
    await createTripIndexer({ events: createTripEventReader(() => redisClient, consumer) }).run({ signal: stop.signal });
    console.info("trip-indexer: stopped");
}

main()
    .catch((err) => {
        // The message only: an error may carry REDIS_URL or MONGODB_URI, which hold the passwords
        console.error(`trip-indexer: ${err.message}`);
        process.exitCode = 1;
    })
    // The MongoDB client of config/ stays open: leave without waiting for it
    .finally(() => process.exit());
