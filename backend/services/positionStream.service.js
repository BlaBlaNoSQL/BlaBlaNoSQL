import { positionModel } from "../models/position.model.js";
import { AppError } from "../utils/AppError.js";

/**
 * @typedef {{ lat: number, lon: number, speed: number | null, ts: string, progress: number }} Position
 */

/**
 * Live positions of a trip, pushed as they are published (Q24): no read in any database per position.
 * @param {{ subscribe: (tripId: string, listener: (message: string) => void) => Promise<() => Promise<void>> }} [model]
 */
export function createPositionStreamService(model = positionModel) {
    return {
        /**
         * Calls onPosition with every position of the trip, until the returned function is called.
         * An unreadable message is logged and skipped: one bad point must not end the stream.
         * @param {string} tripId
         * @param {(position: Position) => void} onPosition
         * @returns {Promise<() => Promise<void>>} Stops following the trip
         * @throws {AppError} 503 when Redis cannot be reached: live tracking is then unavailable
         */
        async follow(tripId, onPosition) {
            const listener = (message) => {
                const position = parsePosition(message);
                if (position) onPosition(position);
                else console.error(`position stream: unreadable message on trip ${tripId}`);
            };
            try {
                return await model.subscribe(tripId, listener);
            } catch (err) {
                console.error(`position stream: cannot follow trip ${tripId} (${err.message})`);
                throw new AppError(503, "SERVICE_UNAVAILABLE", "Live tracking is temporarily unavailable");
            }
        },
    };
}

export const positionStreamService = createPositionStreamService();

/**
 * Reads a published message; only the known fields are kept, so nothing else stored in Redis reaches the client.
 * @param {string} message
 * @returns {Position | null} null when the message is not a valid position
 */
function parsePosition(message) {
    let value;
    try {
        value = JSON.parse(message);
    } catch {
        // Reported by the caller, which knows the trip
        return null;
    }
    if (!isPosition(value)) return null;
    const { lat, lon, speed, ts, progress } = value;
    return { lat, lon, speed, ts, progress };
}

/** @returns {value is Position} */
function isPosition(value) {
    if (typeof value !== "object" || value === null) return false;
    const numbers = [value.lat, value.lon, value.progress];
    // speed is optional in POST /trips/:id/positions: null when the sender did not give it
    const speedOk = value.speed === null || Number.isFinite(value.speed);
    return numbers.every(Number.isFinite) && speedOk && typeof value.ts === "string";
}
