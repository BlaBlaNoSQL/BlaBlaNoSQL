// BlaBlaNoSQL: rebuilds the MongoDB search copy (trips_search) from Cassandra (issue #19), to catch up with a lost
// event or to start again from an empty database. Usage and behaviour: docs/bases/mongodb.md, "Reconstruire la copie".
//
//   node --env-file-if-exists=../.env reindex-mongo.js    (from scripts/)
//
// Empties trips_search, then writes back one document per trip of Cassandra. Exit code 1 when a trip was refused.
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
    if (argv.length > 0) throw new Error(`unknown argument ${argv[0]} (the script takes none)`);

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
        const { removed, read, written, rejected } = await createMongoReindexer({ client, collection }).reindex();

        console.info(`trips_search emptied: ${removed} document(s) removed.`);
        console.info(`Trips read from Cassandra: ${read}; documents written: ${written}.`);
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
