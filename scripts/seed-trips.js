// BlaBlaNoSQL: loads the demo trips (issue #33) into Cassandra (trips and its two search copies) and their search copy
// into MongoDB (trips_search). Usage and behaviour: docs/bases/cassandra.md, "Données de démo".
//
//   npm run seed:trips              loads the trips that are not there yet (replayable, no duplicate)
//   npm run seed:trips -- --reset   removes the demo trips, their bookings and their reviews first (the ratings of the
//                                   people rated are recomputed), then loads the trips with fresh dates
//
// Connection: the API accounts of ../.env (CASSANDRA_*, MONGODB_URI, MONGODB_DB), never the administration accounts.
// Requires database/schema.cql, database/seed-users.cql and database/mongodb/trips-search.js to be loaded first.

import cassandra from "cassandra-driver";
import { MongoClient } from "mongodb";
import { buildDemoTrips, DEMO_TRIP_IDS } from "./lib/demoTrips.js";
import { createRatingReconciler } from "./lib/ratingReconciler.js";
import { createTripSeeder } from "./lib/tripSeeder.js";

function requireEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`missing environment variable ${name} (see .env.example)`);
    return value;
}

async function main(argv) {
    const unknown = argv.filter((arg) => arg !== "--reset");
    if (unknown.length > 0) throw new Error(`unknown argument ${unknown[0]} (only --reset is accepted)`);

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
        const seeder = createTripSeeder({
            client,
            collection: mongo.db(requireEnv("MONGODB_DB")).collection("trips_search"),
            // quietMs 0: the reviews were removed just before; a reset runs on a dev base, without reviews being written
            ratingReconciler: createRatingReconciler({ client, quietMs: 0 }),
        });

        if (argv.includes("--reset")) {
            const { removed, bookings, reviews, ratings } = await seeder.reset(DEMO_TRIP_IDS);
            console.info(`Demo trips removed: ${removed}, with ${bookings} booking(s) and ${reviews} review(s).`);
            console.info(`Ratings recomputed: ${ratings}.`);
        }
        const { created, existing } = await seeder.seed(buildDemoTrips(new Date()));
        console.info(`Demo trips: ${created} created, ${existing} already there (kept as they are).`);
        console.info("Copies written: trips_by_route_date, trips_by_driver and MongoDB trips_search.");
        if (argv.includes("--reset")) {
            // The reloaded documents carry an empty driver rating, and the recomputed ones are not copied to MongoDB
            console.info("Copy the drivers' rating to MongoDB: npm run reindex:mongo -- --yes");
        }
    } finally {
        await Promise.allSettled([client.shutdown(), mongo.close()]);
    }
}

main(process.argv.slice(2)).catch((err) => {
    console.error(`seed-trips: ${err.message}`);
    process.exitCode = 1;
});
