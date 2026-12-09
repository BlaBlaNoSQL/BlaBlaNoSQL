import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";

const { consistencies, BigDecimal, LocalDate, Uuid } = cassandra.types;

/** Q6 and Q7 (docs/bases/requetes.md). */
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };
/** Q10 is the fallback search: a display copy, LOCAL_ONE is enough (docs/bases/requetes.md). */
const ONE = { prepare: true, consistency: consistencies.localOne };

const INSERT_TRIP = `INSERT INTO trips (trip_id, driver_id, origin_city, origin_key, origin_lat, origin_lon,
    destination_city, destination_key, destination_lat, destination_lon, departure_time, price, seats_total, seats_left,
    status, pets, smoking, luggage, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const INSERT_BY_ROUTE_DATE = `INSERT INTO trips_by_route_date (origin_key, destination_key, day, departure_time,
    trip_id, origin_city, destination_city, driver_id, price, seats_left) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const INSERT_BY_DRIVER = `INSERT INTO trips_by_driver (driver_id, departure_time, trip_id, origin_city,
    destination_city, price, seats_total, seats_left, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const SELECT_BY_ID = "SELECT * FROM trips WHERE trip_id = ?";
const SELECT_BY_ROUTE_DATE = `SELECT trip_id, driver_id, origin_city, destination_city, departure_time, price,
    seats_left FROM trips_by_route_date WHERE origin_key = ? AND destination_key = ? AND day = ? LIMIT ?`;

/** Row of trips → trip of docs/api/api-rest.md. Absent options stay null: the driver did not say. */
function toTrip(row) {
    return {
        id: row.trip_id.toString(),
        driverId: row.driver_id.toString(),
        origin: { city: row.origin_city, lat: row.origin_lat, lon: row.origin_lon },
        destination: { city: row.destination_city, lat: row.destination_lat, lon: row.destination_lon },
        departureTime: row.departure_time.toISOString(),
        price: row.price.toNumber(),
        seatsTotal: row.seats_total,
        seatsLeft: row.seats_left,
        status: row.status,
        options: { pets: row.pets, smoking: row.smoking, luggage: row.luggage },
        createdAt: row.created_at.toISOString(),
    };
}

/** Row of trips_by_route_date: only what this copy holds (no status, no options, no driver name or rating). */
function toSearchItem(row) {
    return {
        id: row.trip_id.toString(),
        origin: { city: row.origin_city },
        destination: { city: row.destination_city },
        departureTime: row.departure_time.toISOString(),
        price: row.price.toNumber(),
        seatsLeft: row.seats_left,
        driver: { id: row.driver_id.toString() },
    };
}

/**
 * Trips in Cassandra: tables trips, trips_by_route_date and trips_by_driver (docs/bases/cassandra.md).
 * Cassandra errors propagate unchanged (the service turns an outage into 503).
 * @param {() => import("cassandra-driver").Client | undefined} getClient Read at call time
 */
export function createTripModel(getClient) {
    return {
        /**
         * Q6: one logged BATCH over the three tables. seats_left is written without condition: the trip is new, no
         * booking can target it yet (docs/bases/cassandra.md, "Q6, publier").
         * @param {ReturnType<typeof toTrip>} trip
         * @param {{ originKey: string, destinationKey: string, day: string }} keys Normalized cities, Paris day
         */
        async insert(trip, { originKey, destinationKey, day }) {
            const tripId = Uuid.fromString(trip.id);
            const driverId = Uuid.fromString(trip.driverId);
            const departure = new Date(trip.departureTime);
            const price = BigDecimal.fromString(String(trip.price));
            const { origin, destination, options } = trip;
            await getClient().batch(
                [
                    {
                        query: INSERT_TRIP,
                        params: [
                            tripId,
                            driverId,
                            origin.city,
                            originKey,
                            origin.lat,
                            origin.lon,
                            destination.city,
                            destinationKey,
                            destination.lat,
                            destination.lon,
                            departure,
                            price,
                            trip.seatsTotal,
                            trip.seatsLeft,
                            trip.status,
                            options.pets,
                            options.smoking,
                            options.luggage,
                            new Date(trip.createdAt),
                        ],
                    },
                    {
                        query: INSERT_BY_ROUTE_DATE,
                        params: [
                            originKey,
                            destinationKey,
                            LocalDate.fromString(day),
                            departure,
                            tripId,
                            origin.city,
                            destination.city,
                            driverId,
                            price,
                            trip.seatsLeft,
                        ],
                    },
                    {
                        query: INSERT_BY_DRIVER,
                        params: [
                            driverId,
                            departure,
                            tripId,
                            origin.city,
                            destination.city,
                            price,
                            trip.seatsTotal,
                            trip.seatsLeft,
                            trip.status,
                        ],
                    },
                ],
                { ...QUORUM, logged: true },
            );
        },

        /**
         * Q7: one trip by its id.
         * @param {string} tripId Already validated UUID
         * @returns {Promise<ReturnType<typeof toTrip> | null>}
         */
        async findById(tripId) {
            const row = (await getClient().execute(SELECT_BY_ID, [Uuid.fromString(tripId)], QUORUM)).first();
            return row ? toTrip(row) : null;
        },

        /**
         * Q10: trips of one route and one Paris day, by departure time.
         * @param {{ originKey: string, destinationKey: string, day: string }} keys
         * @param {number} limit
         * @returns {Promise<ReturnType<typeof toSearchItem>[]>}
         */
        async findByRouteAndDay({ originKey, destinationKey, day }, limit) {
            const result = await getClient().execute(
                SELECT_BY_ROUTE_DATE,
                [originKey, destinationKey, LocalDate.fromString(day), limit],
                ONE,
            );
            return result.rows.map(toSearchItem);
        },
    };
}

export const tripModel = createTripModel(() => cassandraClient);
