// BlaBlaNoSQL: GPS simulator of a trip (v0.4). Drives the trip from its departure to its arrival through the API, one
// POST /trips/:id/positions per point, so that the participants see it move live on the tracking page of the front.
//
//   npm run simulate:positions -- --trip d1000000-0000-4000-8000-000000000001
//   npm run simulate:positions -- --trip <id> --interval 1 --points 120 --speed 110
//
// Options: --trip (required, a trip of the driver account below), --interval 2 (seconds between two points),
// --points 60 (points from departure to arrival, both included), --speed 90 (km/h sent with each point, 0 at the
// arrival). Points follow the straight line between the two cities, like the progress computed by the API.
//
// Connection, read in ../.env: API_URL (default http://localhost:3000/api), SIMULATOR_EMAIL and SIMULATOR_PASSWORD, the
// account of the trip's driver (the demo driver by default in .env.example, driver of demo trips 1, 3, 4, 9, 13, 16).
// The API must be running. Ctrl+C stops after the current point. Exit code 1 when the run stops on an error.

import { setTimeout as sleep } from "node:timers/promises";
import { createApiClient, parseArgs, simulateTrip } from "./lib/positionSimulator.js";

function requireEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is missing: copy .env.example to .env and fill it in`);
    return value;
}

async function main(argv) {
    const options = parseArgs(argv);
    const account = { email: requireEnv("SIMULATOR_EMAIL"), password: requireEnv("SIMULATOR_PASSWORD") };
    const api = createApiClient(process.env.API_URL ?? "http://localhost:3000/api", fetch);
    const signal = { aborted: false };
    process.on("SIGINT", () => {
        if (signal.aborted) process.exit(130);
        signal.aborted = true;
        process.stderr.write("Interrupted: stopping after the current point (Ctrl+C again to quit now).\n");
    });

    const { sent, skipped } = await simulateTrip(
        { api, account, signal, wait: (ms) => sleep(ms), now: () => new Date(), log: (line) => console.info(line) },
        options,
    );
    console.info(`Done: ${sent} point(s) sent, ${skipped} skipped.`);
}

main(process.argv.slice(2)).catch((err) => {
    console.error(`Simulation stopped: ${err.message}`);
    process.exitCode = 1;
});
