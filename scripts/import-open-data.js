// BlaBlaNoSQL: imports past carpool trips of the Registre de preuve de covoiturage (data.gouv.fr, Licence Ouverte)
// into Cassandra and the MongoDB search copy, for a realistic volume (issue #12). Source, licence, choices and volume
// obtained: database/open-data.md.
//
//   npm run import:open-data                          (from scripts/: latest month, 20 000 trips)
//   npm run import:open-data -- --month 2026-11 --limit 50000
//   npm run import:open-data -- --file ./2026-11.csv  (a file already downloaded)
//
// Reads the whole monthly file (about 340 MB, streamed, never written to disk) and keeps a sample of `limit` trips
// spread over the month, always the same for the same file. Generated drivers and passengers (password of
// database/open-data.md), status done, bookings confirmed. Run again: creates nothing twice.
// Connection: the API accounts of ../.env (CASSANDRA_*, MONGODB_URI, MONGODB_DB), never the administration accounts.
// Requires database/schema.cql and database/mongodb/trips-search.js. Take a Cassandra snapshot first (database/AGENTS.md).

import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import cassandra from "cassandra-driver";
import { MongoClient } from "mongodb";
import { buildImport, createTripSample, isUsable } from "./lib/openData.js";
import { createOpenDataImporter } from "./lib/openDataImporter.js";
import { readJourneys } from "./lib/rpcCsv.js";
import { createTripSeeder } from "./lib/tripSeeder.js";

const DATASET_API =
    "https://www.data.gouv.fr/api/1/datasets/trajets-realises-en-covoiturage-registre-de-preuve-de-covoiturage/";
const DEFAULT_LIMIT = 20_000;
const MAX_LIMIT = 200_000;
/** bcrypt (cost 12) of the password of every generated account, documented in database/open-data.md. */
const PASSWORD_HASH = "$2b$12$Q3gQeS2tzp1tc3A83KIOCudRCZ6mSPEZ0EQzR2nhq1DsmwGMqikNy";

function requireEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`missing environment variable ${name} (see .env.example)`);
    return value;
}

/**
 * @param {string[]} argv
 * @returns {{ month: string | null, file: string | null, limit: number }}
 */
export function parseArguments(argv) {
    const options = { month: null, file: null, limit: DEFAULT_LIMIT };
    for (let i = 0; i < argv.length; i += 1) {
        const [name, value] = [argv[i], argv[i + 1]];
        if (!["--month", "--file", "--limit"].includes(name)) {
            throw new Error(`unknown argument ${name} (accepted: --month YYYY-MM, --file <path>, --limit <n>)`);
        }
        if (value === undefined) throw new Error(`${name} needs a value`);
        i += 1;
        if (name === "--month") {
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new Error(`--month: expected YYYY-MM, got ${value}`);
            options.month = value;
        } else if (name === "--file") {
            options.file = value;
        } else {
            const limit = Number(value);
            if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
                throw new Error(`--limit: expected a whole number from 1 to ${MAX_LIMIT}, got ${value}`);
            }
            options.limit = limit;
        }
    }
    if (options.month && options.file) throw new Error("--month and --file cannot go together");
    return options;
}

/** URL of the CSV file of a month, or of the latest month, from the data.gouv.fr API. */
async function findMonthFile(month) {
    const response = await fetch(DATASET_API);
    if (!response.ok) throw new Error(`data.gouv.fr answered ${response.status} for the dataset`);
    const files = (await response.json()).resources
        .filter((resource) => /^\d{4}-\d{2}\.csv$/.test(resource.title))
        .sort((a, b) => b.title.localeCompare(a.title));
    const file = month ? files.find((resource) => resource.title === `${month}.csv`) : files[0];
    if (!file) throw new Error(`no file ${month}.csv in the dataset (from ${files.at(-1)?.title} to ${files[0]?.title})`);
    return file;
}

/** Lines of the source: a local file, or the monthly file downloaded as a stream. */
async function openLines({ month, file }) {
    if (file) {
        console.info(`Source: ${file}`);
        return createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    }
    const resource = await findMonthFile(month);
    console.info(`Source: ${resource.title}, ${resource.url}`);
    const response = await fetch(resource.url);
    if (!response.ok || !response.body) throw new Error(`data.gouv.fr answered ${response.status} for ${resource.title}`);
    const input = Readable.fromWeb(response.body);
    input.setEncoding("utf8");
    return createInterface({ input, crlfDelay: Infinity });
}

async function main(argv) {
    const options = parseArguments(argv);
    const sample = createTripSample(options.limit);
    let read = 0;
    let incomplete = 0;
    let unusable = 0;
    for await (const journey of readJourneys(await openLines(options))) {
        read += 1;
        if (!journey) incomplete += 1;
        else if (!isUsable(journey)) unusable += 1;
        else sample.add(journey);
    }
    const rows = buildImport(sample.trips());
    console.info(
        `Rows read: ${read}; left out: ${incomplete} incomplete (town, coordinates, date or seats missing), ` +
            `${unusable} within one city or with a city name without a letter. Sample: ${rows.trips.length} trips ` +
            `(${rows.skipped} left out), ${rows.bookings.length} bookings, ${rows.users.length} accounts.`,
    );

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
        const tripSeeder = createTripSeeder({ client, collection });
        const importer = createOpenDataImporter({ client, tripSeeder, passwordHash: PASSWORD_HASH });
        const result = await importer.run(rows);
        for (const [name, { created, existing }] of Object.entries(result)) {
            console.info(`${name}: ${created} created, ${existing} already there.`);
        }
    } finally {
        await Promise.allSettled([client.shutdown(), mongo.close()]);
    }
}

// Run only as a command, not when the tests import parseArguments
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2)).catch((err) => {
        console.error(`import-open-data: ${err.message}`);
        process.exitCode = 1;
    });
}
