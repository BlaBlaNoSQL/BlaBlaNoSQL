import { positionModel } from "../models/position.model.js";
import { MAX_REPLAY_DAYS, positionHistoryModel } from "../models/positionHistory.model.js";
import { tripModel } from "../models/trip.model.js";
import { tripParticipantModel } from "../models/tripParticipant.model.js";
import { AppError } from "../utils/AppError.js";
import { withCassandra } from "../utils/withCassandra.js";
import { withRedis } from "../utils/withRedis.js";

/** Mean Earth radius, in metres. */
const EARTH_RADIUS_M = 6_371_000;

const DAY_MS = 24 * 60 * 60 * 1000;

const toRadians = (degrees) => (degrees * Math.PI) / 180;

/**
 * Great-circle distance between two points (Haversine formula).
 * @param {[number, number]} a [lat, lon] in degrees
 * @param {[number, number]} b [lat, lon] in degrees
 * @returns {number} Distance in metres
 */
export function distanceMeters([lat1, lon1], [lat2, lon2]) {
    const dLat = toRadians(lat2 - lat1);
    const dLon = toRadians(lon2 - lon1);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Prepares a route once, when it is loaded: the distance from the start to each point.
 * @param {Array<[number, number]>} points [lat, lon] of the route, from departure to arrival
 * @returns {{ points: Array<[number, number]>, cumulative: number[], length: number }}
 */
export function buildRoute(points) {
    if (!Array.isArray(points) || points.length < 2) throw new Error("A route needs at least two points");
    const cumulative = [0];
    for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1] + distanceMeters(points[i - 1], points[i]));
    return { points, cumulative, length: cumulative[cumulative.length - 1] };
}

/**
 * Projects a point on the segment [a, b] in a local flat frame centred on `a` (equirectangular): accurate enough
 * over the length of one road segment.
 * @returns {{ t: number, gap: number }} Position of the projection along the segment (0 to 1), and the squared
 *   distance in metres between the point and its projection
 */
function projectOnSegment(point, a, b) {
    const cosLat = Math.cos(toRadians(a[0]));
    const toXY = ([lat, lon]) => [toRadians(lon - a[1]) * cosLat * EARTH_RADIUS_M, toRadians(lat - a[0]) * EARTH_RADIUS_M];
    const [bx, by] = toXY(b);
    const [px, py] = toXY(point);
    const lengthSquared = bx * bx + by * by;
    const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, (px * bx + py * by) / lengthSquared));
    return { t, gap: (px - t * bx) ** 2 + (py - t * by) ** 2 };
}

/**
 * Two passages of the route closer to the point than this, in metres, are treated as equally close: the earliest one
 * wins. It absorbs GPS noise and lanes drawn a few metres apart on a road travelled both ways.
 */
export const SAME_PLACE_TOLERANCE_M = 50;

/**
 * Progress of a trip along its route, computed once when a position is written (docs/bases/redis.md).
 * The point is matched to the route, then the distance travelled up to that spot is divided by the route length.
 *
 * A route can pass twice near the same place (round trip, crossing). Without memory, the closest passage could be the
 * wrong one and the progress would jump back, or forward. So the search starts at the segment reached by the previous
 * position, and among passages about as close as the closest one (SAME_PLACE_TOLERANCE_M) the earliest wins.
 * The result never goes below the previous progress: a point off the road or a GPS jump cannot make the trip go back.
 * @param {{ points: Array<[number, number]>, cumulative: number[], length: number }} route From buildRoute
 * @param {[number, number]} point Current [lat, lon]
 * @param {number} [previous] Progress of the previous position of this trip, 0 for the first one
 * @returns {number} Between previous and 1
 */
export function computeProgress(route, point, previous = 0) {
    if (route.length === 0) return 0;
    const from = segmentAt(route, previous * route.length);
    const candidates = [];
    for (let i = from; i < route.points.length - 1; i++) {
        const { t, gap } = projectOnSegment(point, route.points[i], route.points[i + 1]);
        const segment = route.cumulative[i + 1] - route.cumulative[i];
        candidates.push({ distance: Math.sqrt(gap), travelled: route.cumulative[i] + t * segment });
    }
    const closest = Math.min(...candidates.map((candidate) => candidate.distance));
    const match = candidates.find((candidate) => candidate.distance <= closest + SAME_PLACE_TOLERANCE_M);
    return Math.min(1, Math.max(previous, match.travelled / route.length));
}

/** Index of the segment that contains the given distance from the start of the route. */
function segmentAt(route, travelled) {
    let i = 0;
    while (i < route.points.length - 2 && route.cumulative[i + 1] <= travelled) i++;
    return i;
}

/**
 * Positions of a trip (docs/api/api-rest.md, "Positions"): recording by the driver (Q20), current position (Q21),
 * history (Q22), and who may read them. The live stream is served by positionStream.service.js.
 * @param {{ trips?: typeof tripModel, live?: typeof positionModel, history?: typeof positionHistoryModel,
 *   participants?: typeof tripParticipantModel, now?: () => Date }} [deps] Replaced in tests
 */
export function createPositionService({
    trips = tripModel,
    live = positionModel,
    history = positionHistoryModel,
    participants = tripParticipantModel,
    now = () => new Date(),
} = {}) {
    async function findTrip(tripId) {
        const trip = await withCassandra(() => trips.findById(tripId));
        if (!trip) throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
        return trip;
    }

    return {
        /**
         * Driver of a trip, for isOwner on POST /trips/:id/positions.
         * @param {string} tripId Already validated UUID
         * @throws {AppError} 404 TRIP_NOT_FOUND
         */
        async getDriverId(tripId) {
            return (await findTrip(tripId)).driverId;
        },

        /**
         * Participants of a trip: its driver and its confirmed passengers (docs/securite/jwt.md).
         * @param {string} tripId Already validated UUID
         * @param {string} userId `sub` of the token
         * @throws {AppError} 404 TRIP_NOT_FOUND, 403 for anyone else
         */
        async checkParticipant(tripId, userId) {
            const trip = await findTrip(tripId);
            if (trip.driverId === userId) return;
            const status = await withCassandra(() => participants.findBookingStatus(tripId, userId));
            if (status !== "confirmed") throw AppError.forbidden("Only the participants of the trip can follow it");
        },

        /**
         * Q20: history in Cassandra first (the reference), then the live position in Redis, which publishes it to the
         * followers of the stream.
         * @param {string} tripId Already validated UUID, trip owned by the caller
         * @param {{ lat: number, lon: number, speed?: number | null, ts?: string }} input Already validated
         * @returns {Promise<{ lat: number, lon: number, speed: number | null, ts: string, progress: number }>}
         */
        async record(tripId, { lat, lon, speed = null, ts }) {
            const trip = await findTrip(tripId);
            const point = { lat, lon, speed, ts: new Date(ts ?? now()).toISOString() };
            // shortcut: progress along the straight line from departure to arrival; use trip_routes (Q27, road
            // itinerary from a routing service) once it exists
            const route = buildRoute([
                [trip.origin.lat, trip.origin.lon],
                [trip.destination.lat, trip.destination.lon],
            ]);
            const previous = (await withRedis(() => live.findCurrent(tripId)))?.progress ?? 0;
            const progress = computeProgress(route, [lat, lon], previous);
            await withCassandra(() => history.saveMany(tripId, [point]));
            await withRedis(() => live.save(tripId, { ...point, progress }));
            return { ...point, progress };
        },

        /**
         * Q21: latest position, from Redis.
         * shortcut: once the Redis key has expired (10 min without a point), answers 404 instead of reading the last
         * row of the history; the front then shows the history alone
         * @param {string} tripId Already validated UUID
         * @throws {AppError} 404 POSITION_NOT_FOUND when the trip has no live position
         */
        async getCurrent(tripId) {
            const position = await withRedis(() => live.findCurrent(tripId));
            if (!position) throw AppError.notFound("No position recorded for this trip", "POSITION_NOT_FOUND");
            return position;
        },

        /**
         * Q22: positions between `from` and `to`, oldest first. Without `to`: up to now. Without `from`: since the
         * trip was published, within the last MAX_REPLAY_DAYS UTC days.
         * @param {string} tripId Already validated UUID
         * @param {{ from?: string, to?: string }} range Already validated (dates, order, length)
         */
        async getHistory(tripId, { from, to } = {}) {
            const end = to ?? now().toISOString();
            let start = from;
            if (start === undefined) {
                const trip = await findTrip(tripId);
                const endDay = Math.floor(Date.parse(end) / DAY_MS) * DAY_MS;
                start = new Date(Math.max(Date.parse(trip.createdAt), endDay - (MAX_REPLAY_DAYS - 1) * DAY_MS));
                start = start.toISOString();
            }
            if (Date.parse(start) > Date.parse(end)) return [];
            return withCassandra(() => history.findRange(tripId, start, end));
        },
    };
}

export const positionService = createPositionService();
