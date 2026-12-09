// BlaBlaNoSQL: proves that each search and statistics query of trips_search reads its index (issue #27). Runs the real
// services of the back end (Q11 with its three sorts, Q12, Q26, Q28) with explain("executionStats") instead of reading
// their documents, and prints the winning plan of each. Usage and outputs: docs/bases/mongodb.md, "Preuves explain()".
//
//   npm run explain:mongo    (from scripts/)
//
// Read only: nothing is written, and the Redis cache of the search is left out (a cached answer has no plan).
// The criteria come from the first planned trip still to come in trips_search: its route, its Paris day, its point of
// departure and its driver; Q26 takes the 365 days up to the end of that day. Exit code 1 when a query does not read the expected index.
// Connection: the API account of ../.env (MONGODB_URI, MONGODB_DB), never the administration account.

import { MongoClient } from "mongodb";
import { createTripSearchQueryModel } from "../backend/models/tripSearchQuery.model.js";
import { createTripStatsModel } from "../backend/models/tripStats.model.js";
import { createTripSearchService } from "../backend/services/tripSearch.service.js";
import { createTripStatsService } from "../backend/services/tripStats.service.js";
import { parisDay } from "../backend/utils/tripKeys.js";
import { createExplainingDb, formatSummary, summarizePlan, usesIndex } from "./lib/mongoExplain.js";

const ROUTE_INDEX = "route_departure_price";

function requireEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`missing environment variable ${name} (see .env.example)`);
    return value;
}

/** First planned trip still to come: the criteria of every query explained. */
async function sampleTrip(collection) {
    const trip = await collection.findOne(
        { status: "planned", departureTime: { $gte: new Date() } },
        { sort: { departureTime: 1 }, projection: { origin: 1, destination: 1, departureTime: 1, driver: 1 } },
    );
    if (!trip) throw new Error("no planned trip to come in trips_search: run seed:trips, then reindex:mongo -- --yes");
    return trip;
}

/** The queries of the doc, each with the index it must read, run through the real services. */
function queries(trip, search, stats) {
    const route = { from: trip.origin.city, to: trip.destination.city, date: parisDay(trip.departureTime) };
    const [lon, lat] = trip.origin.location.coordinates;
    return [
        { label: "Q11 sort departureTime", expectedIndex: ROUTE_INDEX, run: () => search.search(route) },
        { label: "Q11 sort price", expectedIndex: ROUTE_INDEX, run: () => search.search({ ...route, sort: "price" }) },
        { label: "Q11 sort rating", expectedIndex: ROUTE_INDEX, run: () => search.search({ ...route, sort: "rating" }) },
        {
            label: "Q12 nearby",
            expectedIndex: "origin_location_2dsphere",
            run: () => search.nearby({ lat, lon, date: route.date }),
        },
        {
            label: "Q26 route stats",
            expectedIndex: "departure_seats",
            // the default period ends now: it would miss trips still to come, a date alone includes the whole sample day
            run: () => stats.routeStats({ to: route.date }),
        },
        { label: "Q28 driver stats", expectedIndex: "driver_id", run: () => stats.driverStats(trip.driver.id) },
    ];
}

async function main(argv) {
    if (argv.length > 0) throw new Error(`unknown argument ${argv[0]} (this script takes none)`);
    const mongo = new MongoClient(requireEnv("MONGODB_URI"), { serverSelectionTimeoutMS: 5000 });
    try {
        await mongo.connect();
        const db = mongo.db(requireEnv("MONGODB_DB"));
        const trip = await sampleTrip(db.collection("trips_search"));
        const explaining = createExplainingDb(db);
        const noCache = { get: async () => null, set: async () => {} };
        const search = createTripSearchService({ query: createTripSearchQueryModel(() => explaining.db), cache: noCache });
        const stats = createTripStatsService({ stats: createTripStatsModel(() => explaining.db) });

        const { version } = await db.admin().command({ buildInfo: 1 });
        const count = await db.collection("trips_search").estimatedDocumentCount();
        console.info(`MongoDB ${version}, trips_search: about ${count} documents.`);
        console.info(`Sample trip: ${trip.origin.city} -> ${trip.destination.city}, ${trip.departureTime.toISOString()}.`);

        for (const { label, expectedIndex, run } of queries(trip, search, stats)) {
            const before = explaining.plans.length;
            await run();
            const summary = summarizePlan(explaining.plans[before]);
            console.info(formatSummary({ label, expectedIndex, summary }).join("\n"));
            if (!usesIndex(summary, expectedIndex)) process.exitCode = 1;
        }
    } finally {
        await mongo.close();
    }
}

main(process.argv.slice(2)).catch((err) => {
    console.error(`explain-mongo: ${err.message}`);
    process.exitCode = 1;
});
