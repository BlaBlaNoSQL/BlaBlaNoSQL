import { ApiError } from "./apiClient.js";
import { copy, findTrip, isParticipant, trips, userOf, wait } from "./trips.mock.js";

/**
 * FAKE position service, used instead of the API when VITE_USE_MOCK_TRIPS=true (see positions.service.js). It answers
 * with the bodies and the errors of the contract (docs/api/api-rest.md, "Positions"); its stream is real
 * text/event-stream text, read by the same code as the API's.
 *
 * The trip under way of trips.mock.js is simulated fast: it reaches Bordeaux in a few minutes after the page is
 * opened, one position every 2 seconds. The stream closes every 30 seconds, to show the reconnection.
 * In memory only. Never meant for production.
 */

/** How long the demo trips take, on the road. */
const ROAD_DURATION_MS = 175 * 60_000;
/** How long the rest of the trip under way takes, on screen. */
const DEMO_REST_MS = 4 * 60_000;
const STREAM_PERIOD_MS = 2000;
/** Positions sent before the mock closes the stream, as a cut would, to show the reconnection. */
const POSITIONS_PER_STREAM = 15;
const RETRY_MS = 3000;

/** Road from Limoges to Bordeaux by Angoulême (N141, N10), in WGS 84. Other trips go in a straight line. */
const LIMOGES_BORDEAUX = [
    [45.8336, 1.2611],
    [45.888, 0.901],
    [45.743, 0.385],
    [45.6484, 0.1562],
    [45.472, -0.154],
    [45.242, -0.252],
    [45.0, -0.445],
    [44.8378, -0.5792],
];

const startedAt = Date.now();
/** The demo trip under way, the only one simulated fast. */
const underway = trips.find((trip) => trip.status === "in_progress");

/** @param {object} trip @returns {number[][]} Points of its road */
function roadOf(trip) {
    const { origin, destination } = trip;
    const road = [
        [origin.lat, origin.lon],
        [destination.lat, destination.lon],
    ];
    if (origin.city === "Limoges" && destination.city === "Bordeaux") return LIMOGES_BORDEAUX;
    if (origin.city === "Bordeaux" && destination.city === "Limoges") return [...LIMOGES_BORDEAUX].reverse();
    return road;
}

/**
 * @param {number[][]} road
 * @param {number} progress Between 0 and 1, along the road
 * @returns {{ lat: number, lon: number }}
 */
function pointAt(road, progress) {
    const legs = road.slice(1).map((point, index) => Math.hypot(point[0] - road[index][0], point[1] - road[index][1]));
    let left = progress * legs.reduce((sum, length) => sum + length, 0);
    for (const [index, length] of legs.entries()) {
        if (left <= length || index === legs.length - 1) {
            const share = length === 0 ? 0 : Math.min(1, left / length);
            const [fromLat, fromLon] = road[index];
            const [toLat, toLon] = road[index + 1];
            const round = (value) => Math.round(value * 10_000) / 10_000;
            return { lat: round(fromLat + (toLat - fromLat) * share), lon: round(fromLon + (toLon - fromLon) * share) };
        }
        left -= length;
    }
    return { lat: road[0][0], lon: road[0][1] };
}

/** @param {number} progress @returns {number} km/h, between about 60 and 110 */
const speedAt = (progress) => Math.round(85 + 25 * Math.sin(progress * 23));

/**
 * Where the trip is now. The trip under way moves faster than real time; the others have arrived, or not left.
 * @param {object} trip
 * @returns {number | null} Progress between 0 and 1, null before the departure
 */
function progressOf(trip) {
    if (trip.status === "done") return 1;
    if (trip.status !== "in_progress") return null;
    const onRoad = (startedAt - Date.parse(trip.departureTime)) / ROAD_DURATION_MS;
    const progress = Math.min(1, onRoad + ((Date.now() - startedAt) / DEMO_REST_MS) * (1 - onRoad));
    if (progress >= 1) trip.status = "done";
    return progress;
}

/**
 * When the trip was at this progress: real time until the page was opened, then the fast simulation.
 * @param {object} trip
 * @param {number} progress
 * @returns {string} ISO 8601
 */
function timeAt(trip, progress) {
    const departure = Date.parse(trip.departureTime);
    const onRoadAtStart = Math.min(1, (startedAt - departure) / ROAD_DURATION_MS);
    if (trip === underway && progress > onRoadAtStart) {
        return new Date(startedAt + ((progress - onRoadAtStart) / (1 - onRoadAtStart)) * DEMO_REST_MS).toISOString();
    }
    return new Date(departure + progress * ROAD_DURATION_MS).toISOString();
}

/**
 * @param {object} trip
 * @param {number} progress
 * @returns {{ lat: number, lon: number, speed: number, ts: string, progress: number }} As the contract gives it
 */
function positionAt(trip, progress) {
    return { ...pointAt(roadOf(trip), progress), speed: speedAt(progress), ts: timeAt(trip, progress), progress };
}

/**
 * The trip, when the token belongs to one of its participants.
 * @param {string} token
 * @param {string} tripId
 */
async function tripFollowedBy(token, tripId) {
    const user = await userOf(token);
    const trip = findTrip(tripId);
    if (!isParticipant(user.id, trip)) throw new ApiError("FORBIDDEN", "Only the participants of the trip", 403);
    return trip;
}

/** @param {string} token @param {string} tripId */
export async function getCurrentPosition(token, tripId) {
    await wait();
    const trip = await tripFollowedBy(token, tripId);
    const progress = progressOf(trip);
    // No error code: the contract gives none for a trip without any position yet
    if (progress === null) throw new ApiError("HTTP_ERROR", "No position recorded for this trip", 404);
    return copy(positionAt(trip, progress));
}

/** @param {string} token @param {string} tripId */
export async function getPositionHistory(token, tripId) {
    await wait();
    const trip = await tripFollowedBy(token, tripId);
    const progress = progressOf(trip);
    // Not left yet: nothing recorded
    if (progress === null) return { items: [] };
    const items = [];
    // One point per percent of the road, as a GPS would record one every couple of minutes
    for (let step = 0; step <= Math.floor(progress * 100); step += 1) {
        const { lat, lon, speed, ts } = positionAt(trip, step / 100);
        items.push({ lat, lon, speed, ts });
    }
    return { items };
}

/**
 * `GET /trips/:id/positions/stream`: a text/event-stream body, closed by the mock after a while or by `signal`.
 * @param {string} token
 * @param {string} tripId
 * @param {AbortSignal} signal
 * @returns {Promise<{ body: ReadableStream<Uint8Array> }>} What positions.service.js reads of a fetch Response
 */
export async function openPositionStream(token, tripId, signal) {
    await wait();
    const trip = await tripFollowedBy(token, tripId);
    const encoder = new TextEncoder();
    let timer;

    const body = new ReadableStream({
        start(controller) {
            let sent = 0;
            let isOpen = true;
            const send = (text) => controller.enqueue(encoder.encode(text));
            const stop = () => {
                clearInterval(timer);
                isOpen = false;
                controller.close();
            };
            send(`retry: ${RETRY_MS}\n: ping\n\n`);
            timer = setInterval(() => {
                const progress = progressOf(trip);
                if (progress === null) return send(": ping\n\n");
                send(`event: position\ndata: ${JSON.stringify(positionAt(trip, progress))}\n\n`);
                sent += 1;
                if (progress >= 1 || sent >= POSITIONS_PER_STREAM) stop();
            }, STREAM_PERIOD_MS);
            signal.addEventListener("abort", () => {
                clearInterval(timer);
                if (isOpen) controller.error(signal.reason);
                isOpen = false;
            });
        },
        cancel() {
            clearInterval(timer);
        },
    });
    return { body };
}
