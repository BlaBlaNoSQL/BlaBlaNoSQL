/**
 * GPS simulator of a trip (v0.4): drives the trip from its departure to its arrival and sends each point to the API with
 * POST /trips/:id/positions, the driver's token in hand (docs/securite/jwt.md, "Identité du simulateur"). The API then
 * stores the point and pushes it to the followers of the live stream. Everything that talks to the outside (fetch,
 * clock, wait, output) is passed in, so that the tests run without an API.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Defaults: a 2-minute demo, 60 points 2 seconds apart, at a road speed. */
export const DEFAULTS = Object.freeze({ interval: 2, points: 60, speed: 90 });
/** Same bound as the API (backend/middlewares/validatePosition.js). */
export const SPEED_MAX_KMH = 300;

/**
 * Reads `--trip <uuid> [--interval s] [--points n] [--speed km/h]`.
 * @param {string[]} argv Arguments after the script name
 * @returns {{ trip: string, interval: number, points: number, speed: number }}
 * @throws {Error} with a message for the person who ran the script
 */
export function parseArgs(argv) {
    const options = { ...DEFAULTS, trip: undefined };
    for (let i = 0; i < argv.length; i += 2) {
        const [name, value] = [argv[i], argv[i + 1]];
        if (value === undefined) throw new Error(`Missing value after ${name}`);
        if (name === "--trip") options.trip = value;
        else if (name === "--interval") options.interval = Number(value);
        else if (name === "--points") options.points = Number(value);
        else if (name === "--speed") options.speed = Number(value);
        else throw new Error(`Unknown option ${name}`);
    }
    if (!UUID.test(options.trip ?? "")) throw new Error("--trip must be the id (UUID) of a trip of the driver");
    if (!(options.interval > 0)) throw new Error("--interval must be a number of seconds greater than 0");
    if (!Number.isInteger(options.points) || options.points < 2) throw new Error("--points must be an integer ≥ 2");
    if (!(options.speed >= 0 && options.speed <= SPEED_MAX_KMH)) {
        throw new Error(`--speed must be a number of km/h from 0 to ${SPEED_MAX_KMH}`);
    }
    return options;
}

/**
 * `count` points from `from` to `to`, both included, evenly spaced on the straight line: the API measures the progress
 * on that same line until the road itinerary exists (trip_routes, Q27).
 * @param {{ lat: number, lon: number }} from
 * @param {{ lat: number, lon: number }} to
 * @param {number} count ≥ 2
 * @returns {{ lat: number, lon: number }[]}
 */
export function interpolate(from, to, count) {
    return Array.from({ length: count }, (_, i) => {
        const t = i / (count - 1);
        // 6 decimals: about 10 cm, what a GPS gives
        const round = (value) => Math.round(value * 1e6) / 1e6;
        return { lat: round(from.lat + (to.lat - from.lat) * t), lon: round(from.lon + (to.lon - from.lon) * t) };
    });
}

/** HTTP error of the API, with its status and its error code (`{ error: { code, message } }`). */
export class ApiError extends Error {
    constructor(status, code, message) {
        super(`${status} ${code ?? ""} ${message ?? ""}`.trim());
        this.status = status;
        this.code = code;
    }
}

/**
 * The three API calls the simulator needs.
 * @param {string} baseUrl Such as http://localhost:3000/api
 * @param {typeof fetch} fetchFn
 */
export function createApiClient(baseUrl, fetchFn) {
    async function call(path, { method = "GET", token, body } = {}) {
        const headers = { Accept: "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const res = await fetchFn(`${baseUrl}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new ApiError(res.status, data?.error?.code, data?.error?.message);
        return data;
    }

    return {
        /** @returns {Promise<string>} Access token */
        async login(email, password) {
            return (await call("/auth/login", { method: "POST", body: { email, password } })).accessToken;
        },
        /** Public detail of a trip: its departure and arrival. */
        getTrip(tripId) {
            return call(`/trips/${tripId}`);
        },
        /** @returns {Promise<{ lat: number, lon: number, speed: number | null, ts: string, progress: number }>} */
        sendPosition(token, tripId, position) {
            return call(`/trips/${tripId}/positions`, { method: "POST", token, body: position });
        },
    };
}

/**
 * Drives one trip: logs in, reads the trip, then sends one point every `interval` seconds until the arrival.
 * The access token lasts 15 minutes: on a 401 the simulator logs in again and sends the point once more. A 5xx or a
 * network error skips the point (the next one replaces it); any other error (403: not the driver of the trip, 404,
 * 400) stops the run.
 * @param {object} deps
 * @param {ReturnType<typeof createApiClient>} deps.api
 * @param {{ email: string, password: string }} deps.account Driver of the trip
 * @param {(ms: number) => Promise<void>} deps.wait
 * @param {() => Date} deps.now
 * @param {(line: string) => void} deps.log
 * @param {{ aborted: boolean }} [deps.signal] Ctrl+C: stops after the current point
 * @param {{ trip: string, interval: number, points: number, speed: number }} options
 * @returns {Promise<{ sent: number, skipped: number }>}
 */
export async function simulateTrip({ api, account, wait, now, log, signal = { aborted: false } }, options) {
    let token = await api.login(account.email, account.password);
    const trip = await api.getTrip(options.trip);
    log(`Trip ${trip.origin.city} → ${trip.destination.city}: ${options.points} points, one every ${options.interval} s`);

    const send = (point) => api.sendPosition(token, options.trip, point);
    let sent = 0;
    let skipped = 0;
    const points = interpolate(trip.origin, trip.destination, options.points);
    for (const [i, { lat, lon }] of points.entries()) {
        if (signal.aborted) break;
        // Stopped at the arrival: the last point has no speed left
        const point = { lat, lon, speed: i === points.length - 1 ? 0 : options.speed, ts: now().toISOString() };
        try {
            const saved = await send(point).catch(async (err) => {
                if (err.status !== 401) throw err;
                token = await api.login(account.email, account.password);
                return send(point);
            });
            sent += 1;
            log(`${i + 1}/${points.length}  ${lat}, ${lon}  ${Math.round(saved.progress * 100)} %`);
        } catch (err) {
            if (err.status !== undefined && err.status < 500) throw err;
            skipped += 1;
            log(`${i + 1}/${points.length}  skipped (${err.message}), the next point replaces it`);
        }
        if (i < points.length - 1 && !signal.aborted) await wait(options.interval * 1000);
    }
    return { sent, skipped };
}
