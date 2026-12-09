import { openStream, request } from "./apiClient.js";
import { USE_MOCK_TRIPS as USE_MOCK, bearer, invalid, isDate, readItems } from "./responses.js";
import { readEventStream } from "./sse.js";

/**
 * Calls of the position routes, as described in docs/api/api-rest.md ("Positions", contract of v0.4):
 * `GET /trips/:id/positions/current`, `GET /trips/:id/positions` and the live stream `GET /trips/:id/positions/stream`
 * (Server-Sent Events). This file is the only one that knows the shape of their bodies. Participants of the trip only.
 *
 * The stream is read with `fetch` rather than EventSource, which cannot send the `Authorization` header: the API only
 * has to accept the usual `Bearer` token on this route (choice of the React team, 09/12/2026).
 *
 * Gaps of the contract, to settle with the API team:
 * - `GET /positions/current` answers 404 both for an unknown trip (`TRIP_NOT_FOUND`) and for a trip without any
 *   position yet: the second one is told apart by the missing `TRIP_NOT_FOUND` code. A code of its own would be safer;
 * - the contract gives coordinates only: no place name ("Angoulême, N10") nor estimated arrival time, both shown on
 *   mock-up 04. The screen shows the coordinates and the speed instead.
 */

/**
 * @typedef {object} Position
 * @property {number} lat
 * @property {number} lon
 * @property {number | null} speed km/h
 * @property {string} ts ISO 8601
 * @property {number | null} progress Between 0 and 1; not given by the history
 */

/** Delay before reconnecting to the stream, until the stream itself gives one (`retry:`). */
export const DEFAULT_RETRY_MS = 5000;

/** @returns {Promise<typeof import("./positions.mock.js")>} The fake service, imported only when asked for */
function loadMock() {
    return import("./positions.mock.js");
}

/** @param {unknown} value @param {number} limit @returns {boolean} */
const isCoordinate = (value, limit) => Number.isFinite(value) && Math.abs(value) <= limit;

/**
 * @param {any} body
 * @returns {Position}
 */
export function toPosition(body) {
    const { lat, lon, speed, ts, progress } = body ?? {};
    const valid =
        isCoordinate(lat, 90) &&
        isCoordinate(lon, 180) &&
        isDate(ts) &&
        (speed == null || (Number.isFinite(speed) && speed >= 0)) &&
        (progress == null || (Number.isFinite(progress) && progress >= 0 && progress <= 1));
    if (!valid) throw invalid("a position");
    return { lat, lon, speed: speed ?? null, ts, progress: progress ?? null };
}

/**
 * Last position of the trip.
 * @param {string} token
 * @param {string} tripId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Position | null>} Null when the trip has no position yet
 * @throws {ApiError} 403 when the person is not a participant, 404 `TRIP_NOT_FOUND`
 */
export async function getCurrentPosition(token, tripId, { signal } = {}) {
    try {
        const body = USE_MOCK
            ? await (await loadMock()).getCurrentPosition(token, tripId)
            : await request(`/trips/${encodeURIComponent(tripId)}/positions/current`, {
                  signal,
                  headers: bearer(token),
              });
        return toPosition(body);
    } catch (error) {
        if (error?.status === 404 && error.code !== "TRIP_NOT_FOUND") return null;
        throw error;
    }
}

/**
 * Every position recorded for the trip, oldest first, to replay it.
 * @param {string} token
 * @param {string} tripId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Position[]>}
 */
export async function getPositionHistory(token, tripId, { signal } = {}) {
    const body = USE_MOCK
        ? await (await loadMock()).getPositionHistory(token, tripId)
        : await request(`/trips/${encodeURIComponent(tripId)}/positions`, { signal, headers: bearer(token) });
    return readItems(body)
        .map(toPosition)
        .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

/**
 * Follows the trip live: hands over each new position until the stream closes or `signal` is aborted. The stream does
 * not send the current position when it opens: read it with getCurrentPosition() in `onOpen`.
 * @param {string} token
 * @param {string} tripId
 * @param {object} options
 * @param {AbortSignal} options.signal Abort it to close the stream
 * @param {() => void} options.onOpen The stream is open
 * @param {(position: Position) => void} options.onPosition
 * @param {(delayMs: number) => void} options.onRetry The stream asks for this delay before reconnecting, in ms
 * @returns {Promise<void>} Resolved when the API closes the stream
 * @throws {ApiError} 403 when the person is not a participant, 404 `TRIP_NOT_FOUND`, 503; and when the connection drops
 */
export async function followPositions(token, tripId, { signal, onOpen, onPosition, onRetry }) {
    const response = USE_MOCK
        ? await (await loadMock()).openPositionStream(token, tripId, signal)
        : await openStream(`/trips/${encodeURIComponent(tripId)}/positions/stream`, {
              signal,
              headers: bearer(token),
          });
    onOpen();

    await readEventStream(response.body, {
        onRetry,
        onEvent: ({ event, data }) => {
            if (event !== "position") return;
            let position;
            try {
                position = toPosition(JSON.parse(data));
            } catch {
                // One unreadable point is skipped: the next ones still arrive
                console.warn("A position of the stream could not be read", data);
                return;
            }
            onPosition(position);
        },
    });
}
