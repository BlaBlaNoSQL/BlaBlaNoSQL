// BlaBlaNoSQL: rebuilds the MongoDB search copy (trips_search) from Cassandra (issue #19), to catch up with a lost
// event or to start again from an empty database. Usage and behaviour: docs/bases/mongodb.md, "Reconstruire la copie".
//
//   npm run reindex:mongo -- --yes    (from scripts/)
//
// Writes one document per trip of Cassandra, unless its copy is newer, then removes the documents of the other trips
// (same end state as emptying trips_search and rebuilding it, without a time when the search is empty). Exit code 1
// when a trip was refused.
// --yes is required: without it, nothing is read, written or removed (a run by mistake during a demo, for example).
// The trip-indexer consumer may keep running: a copy it wrote meanwhile is kept (docs/bases/mongodb.md).
// Connection: the API accounts of ../.env (CASSANDRA_*, MONGODB_URI, MONGODB_DB), never the administration accounts.
// Requires the collection, its validation and its indexes: database/mongodb/trips-search.js.

import cassandra from "cassandra-driver";
import { MongoClient } from "mongodb";
import { createMongoReindexer } from "./lib/mongoReindexer.js";

function requireEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`missing environment variable ${name} (see .env.example)`);
    return value;
}

async function main(argv) {
    const unknown = argv.filter((arg) => arg !== "--yes");
    if (unknown.length > 0) throw new Error(`unknown argument ${unknown[0]} (only --yes is accepted)`);
    if (!argv.includes("--yes")) {
        throw new Error(
            "this rewrites trips_search and removes the trips absent from Cassandra: run again with --yes (npm run reindex:mongo -- --yes)",
        );
    }

    const client = new cassandra.Client({
        contactPoints: requireEnv("CASSANDRA_CONTACT_POINTS").split(","),
        localDataCenter: requireEnv("CASSANDRA_LOCAL_DC"),
        keyspace: requireEnv("CASSANDRA_KEYSPACE"),
        authProvider: new cassandra.auth.PlainTextAuthProvider(requireEnv("CASSANDRA_USER"), requireEnv("CASSANDRA_PASSWORD")),
    });
    const mongo = new MongoClient(requireEnv("MONGODB_URI"), { serverSelectionTimeoutMS: 5000 });

    try {
        await client.connect();
        await mongo.connect();
        const collection = mongo.db(requireEnv("MONGODB_DB")).collection("trips_search");
        const { removed, read, written, kept, rejected } = await createMongoReindexer({ client, collection }).reindex();

        console.info(`Trips read from Cassandra: ${read}; documents written: ${written}.`);
        console.info(`Documents kept (newer or deleted copy): ${kept}.`);
        console.info(`Documents removed (trip absent from Cassandra or refused): ${removed}.`);
        if (rejected.length > 0) {
            console.error(`${rejected.length} trip(s) refused:`);
            for (const { tripId, reason } of rejected) console.error(`  ${tripId}: ${reason}`);
            process.exitCode = 1;
        }
    } finally {
        await Promise.allSettled([client.shutdown(), mongo.close()]);
    }
}

main(process.argv.slice(2)).catch((err) => {
    console.error(`reindex-mongo: ${err.message}`);
    process.exitCode = 1;
});
