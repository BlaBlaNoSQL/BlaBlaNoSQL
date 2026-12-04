/** Mean Earth radius, in metres. */
const EARTH_RADIUS_M = 6_371_000;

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
 * Progress of a trip along its route, computed once when a position is written (docs/bases/redis.md).
 * The point is matched to the closest segment of the route, then the distance travelled up to that spot is divided by
 * the route length. A point off the road counts where it is closest to the road, never as going back.
 * @param {{ points: Array<[number, number]>, cumulative: number[], length: number }} route From buildRoute
 * @param {[number, number]} point Current [lat, lon]
 * @returns {number} Between 0 (departure) and 1 (arrival)
 */
export function computeProgress(route, point) {
    if (route.length === 0) return 0;
    let best = { gap: Infinity, travelled: 0 };
    for (let i = 0; i < route.points.length - 1; i++) {
        const { t, gap } = projectOnSegment(point, route.points[i], route.points[i + 1]);
        if (gap < best.gap) {
            const segment = route.cumulative[i + 1] - route.cumulative[i];
            best = { gap, travelled: route.cumulative[i] + t * segment };
        }
    }
    return Math.min(1, Math.max(0, best.travelled / route.length));
}
