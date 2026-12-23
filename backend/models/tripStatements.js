// Q6 statements (publish a trip, docs/bases/requetes.md), shared by backend/models/trip.model.js and the demo trips
// loader scripts/lib/tripSeeder.js (issue #94): both write the same columns, keys and copies.
// No import on purpose: scripts/ loads this file without the dependencies of backend/ (the caller converts the values
// to the driver types, and gives the Paris day of trips_by_route_date).

/** Every column of trips written at publication, in the order of the parameters of INSERT_TRIP. */
export const TRIP_COLUMNS = [
    "trip_id",
    "driver_id",
    "origin_city",
    "origin_key",
    "origin_lat",
    "origin_lon",
    "destination_city",
    "destination_key",
    "destination_lat",
    "destination_lon",
    "departure_time",
    "price",
    "seats_total",
    "seats_left",
    "status",
    "version",
    "pets",
    "smoking",
    "luggage",
    "created_at",
];

/** trips.version at publication: each lightweight transaction on trips raises it by 1 (Q8, Q13, Q14). */
export const FIRST_VERSION = 1;

/** Publication by the API: a new trip_id, no condition needed. */
export const INSERT_TRIP = `INSERT INTO trips (${TRIP_COLUMNS.join(", ")}) VALUES (${TRIP_COLUMNS.map(() => "?").join(", ")})`;
/** Loading of fixed ids (demo trips, import): a trip already there keeps its seats and dates. */
export const INSERT_TRIP_IF_ABSENT = `${INSERT_TRIP} IF NOT EXISTS`;

const INSERT_BY_ROUTE_DATE =
    "INSERT INTO trips_by_route_date (origin_key, destination_key, day, departure_time, trip_id, origin_city, " +
    "destination_city, driver_id, price, seats_left) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const INSERT_BY_DRIVER =
    "INSERT INTO trips_by_driver (driver_id, departure_time, trip_id, origin_city, destination_city, price, seats_total, " +
    "seats_left, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";

const DELETE_BY_ROUTE_DATE =
    "DELETE FROM trips_by_route_date WHERE origin_key = ? AND destination_key = ? AND day = ? AND departure_time = ? " +
    "AND trip_id = ?";
const DELETE_BY_DRIVER = "DELETE FROM trips_by_driver WHERE driver_id = ? AND departure_time = ? AND trip_id = ?";

/**
 * Parameters of INSERT_TRIP, in TRIP_COLUMNS order. A column missing from the row is sent as null.
 * @param {Record<string, unknown>} row Row of trips with the driver types (Uuid, BigDecimal, Date)
 */
export function tripParams(row) {
    return TRIP_COLUMNS.map((column) => row[column] ?? null);
}

/**
 * The two copies of Q6 (trips_by_route_date, trips_by_driver), built from a row of trips: statements for a logged BATCH.
 * @param {Record<string, any>} row Row of trips with the driver types
 * @param {unknown} day Paris day of the departure, as a driver LocalDate (partition of trips_by_route_date)
 * @returns {{ query: string, params: unknown[] }[]}
 */
export function copyStatements(row, day) {
    return [
        {
            query: INSERT_BY_ROUTE_DATE,
            params: [
                row.origin_key,
                row.destination_key,
                day,
                row.departure_time,
                row.trip_id,
                row.origin_city,
                row.destination_city,
                row.driver_id,
                row.price,
                row.seats_left,
            ],
        },
        {
            query: INSERT_BY_DRIVER,
            params: [
                row.driver_id,
                row.departure_time,
                row.trip_id,
                row.origin_city,
                row.destination_city,
                row.price,
                row.seats_total,
                row.seats_left,
                row.status,
            ],
        },
    ];
}

/**
 * Removal of the two copies of a trip (Q8), same parameters as copyStatements: only their full primary keys are used.
 * @param {Record<string, any>} row Row of trips with the driver types
 * @param {unknown} day Paris day of the departure, as a driver LocalDate
 * @returns {{ query: string, params: unknown[] }[]}
 */
export function deleteCopyStatements(row, day) {
    return [
        {
            query: DELETE_BY_ROUTE_DATE,
            params: [row.origin_key, row.destination_key, day, row.departure_time, row.trip_id],
        },
        { query: DELETE_BY_DRIVER, params: [row.driver_id, row.departure_time, row.trip_id] },
    ];
}
