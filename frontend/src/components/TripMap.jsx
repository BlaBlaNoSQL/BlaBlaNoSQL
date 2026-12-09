import styles from "./TripMap.module.css";

const WIDTH = 840;
const HEIGHT = 630;
const MARGIN = 70;
/** Decorative streets of the background, as on mock-up 04, in parts of the width and of the height. */
const STREETS_X = [0.22, 0.5, 0.78];
const STREETS_Y = [0.33, 0.7];

/**
 * @typedef {{ lat: number, lon: number }} Point
 */

/**
 * Projects the points on the drawing: longitudes shrink with the latitude, so that the shapes keep their proportions.
 * @param {Point[]} points
 * @returns {(point: Point) => { x: number, y: number }}
 */
function projection(points) {
    const lats = points.map(({ lat }) => lat);
    const lons = points.map(({ lon }) => lon);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const shrink = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
    const spanX = Math.max((maxLon - minLon) * shrink, 0.01);
    const spanY = Math.max(maxLat - minLat, 0.01);
    const scale = Math.min((WIDTH - 2 * MARGIN) / spanX, (HEIGHT - 2 * MARGIN) / spanY);
    const offsetX = (WIDTH - spanX * scale) / 2;
    const offsetY = (HEIGHT - spanY * scale) / 2;
    return ({ lat, lon }) => ({
        x: offsetX + (lon - minLon) * shrink * scale,
        y: offsetY + (maxLat - lat) * scale,
    });
}

/** @param {{ x: number, y: number }[]} points @returns {string} */
const toPath = (points) => points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

/**
 * Drawing of a trip (mock-up 04): the road travelled, what is left to the arrival, the departure (empty circle), the
 * arrival (full circle) and the position shown. Not a real map: the coordinates are drawn without any map background.
 * Its text alternative is given by `label`; the same information is written next to it on the screen.
 * @param {object} props
 * @param {string} props.label What the drawing shows, read by screen readers
 * @param {{ city: string, point: Point | null }} props.origin
 * @param {{ city: string, point: Point | null }} props.destination
 * @param {Point[]} props.travelled Positions so far, oldest first
 * @param {Point | null} props.marker Position shown: the last one, or the one chosen in the replay
 */
export function TripMap({ label, origin, destination, travelled, marker }) {
    const ends = [origin.point, destination.point].filter(Boolean);
    const all = [...ends, ...travelled];
    if (all.length === 0) {
        return (
            <div className={styles.map} role="img" aria-label={label}>
                <p className={styles.empty} aria-hidden="true">
                    Aucune position à afficher pour l'instant
                </p>
            </div>
        );
    }

    const project = projection(all);
    const travelledPath = travelled.map(project);
    const markerAt = marker ? project(marker) : null;
    const start = travelledPath.at(-1) ?? (origin.point ? project(origin.point) : null);
    const end = destination.point ? project(destination.point) : null;

    return (
        <div className={styles.map}>
            <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label} className={styles.svg}>
                <g className={styles.streets} aria-hidden="true">
                    {STREETS_X.map((share) => (
                        <line key={`x${share}`} x1={share * WIDTH} y1="0" x2={share * WIDTH} y2={HEIGHT} />
                    ))}
                    {STREETS_Y.map((share) => (
                        <line key={`y${share}`} x1="0" y1={share * HEIGHT} x2={WIDTH} y2={share * HEIGHT} />
                    ))}
                </g>

                {start && end && <line x1={start.x} y1={start.y} x2={end.x} y2={end.y} className={styles.remaining} />}
                {travelledPath.length > 1 && (
                    <>
                        <polyline points={toPath(travelledPath)} className={styles.roadOutline} />
                        <polyline points={toPath(travelledPath)} className={styles.road} />
                    </>
                )}

                {origin.point && <Place at={project(origin.point)} name={origin.city} isArrival={false} />}
                {destination.point && <Place at={project(destination.point)} name={destination.city} isArrival />}

                {markerAt && (
                    <g className={styles.marker}>
                        <circle cx={markerAt.x} cy={markerAt.y} r="20" className={styles.markerHalo} />
                        <circle cx={markerAt.x} cy={markerAt.y} r="10" className={styles.markerDot} />
                    </g>
                )}
            </svg>
        </div>
    );
}

/**
 * Departure (empty circle) or arrival (full circle), with the city name: the shape tells them apart, not the colour.
 * @param {{ at: { x: number, y: number }, name: string, isArrival: boolean }} props
 */
function Place({ at, name, isArrival }) {
    // Under the point, clear of the road, which leaves it sideways; kept inside the drawing near an edge
    const below = at.y < HEIGHT - 60;
    return (
        <g>
            <circle cx={at.x} cy={at.y} r="12" className={isArrival ? styles.arrival : styles.departure} />
            <text
                x={Math.min(Math.max(at.x, 90), WIDTH - 90)}
                y={below ? at.y + 46 : at.y - 26}
                textAnchor="middle"
                className={styles.placeName}
            >
                {name}
            </text>
        </g>
    );
}
