import { FIRST_VERSION } from "../../backend/models/tripStatements.js";
import { cityKey, parisDayAfter, parisTime } from "../../backend/utils/tripKeys.js";

/**
 * Demo trips (issue #33), for the v0.3 acceptance test: search by departure city, arrival city and day, with a price
 * filter and a free seats filter. Generated data, no real person; drivers are the demo accounts of
 * database/seed-users.cql. City coordinates: city centres, WGS 84, rounded.
 */

export const DRIVERS = {
    dominique: "d0000000-0000-4000-8000-000000000002",
    charlie: "d0000000-0000-4000-8000-000000000005",
    morgan: "d0000000-0000-4000-8000-000000000006",
};

const CITIES = {
    bordeaux: { city: "Bordeaux", lat: 44.8378, lon: -0.5792 },
    limoges: { city: "Limoges", lat: 45.8336, lon: 1.2611 },
    lyon: { city: "Lyon", lat: 45.764, lon: 4.8357 },
    marseille: { city: "Marseille", lat: 43.2965, lon: 5.3698 },
    nantes: { city: "Nantes", lat: 47.2184, lon: -1.5536 },
    paris: { city: "Paris", lat: 48.8566, lon: 2.3522 },
    saintEtienne: { city: "Saint-Étienne", lat: 45.4397, lon: 4.3872 },
    toulouse: { city: "Toulouse", lat: 43.6047, lon: 1.4442 },
};

/**
 * One line per trip: fixed id (so that loading again creates no duplicate), day after the loading day, Paris time.
 * Several trips share an axis and a day (Paris → Lyon, Limoges → Bordeaux) with different prices and seats, so that
 * the price and free seats filters have something to sort out. The 00:30 departure checks the Paris day of the key.
 */
const PLAN = [
    [1, "dominique", "limoges", "bordeaux", 1, "08:00", "18.50", 3, { luggage: "medium" }],
    [2, "charlie", "limoges", "bordeaux", 1, "17:30", "15.00", 2, { pets: true, luggage: "small" }],
    [3, "dominique", "limoges", "bordeaux", 3, "09:15", "20.00", 4, { luggage: "large" }],
    [4, "dominique", "bordeaux", "limoges", 2, "18:00", "18.50", 3, { luggage: "medium" }],
    [5, "morgan", "limoges", "paris", 1, "06:30", "35.00", 4, { luggage: "large" }],
    [6, "charlie", "limoges", "paris", 2, "14:00", "32.00", 1, { luggage: "small" }],
    [7, "morgan", "paris", "lyon", 1, "07:45", "29.00", 3, { luggage: "medium" }],
    [8, "charlie", "paris", "lyon", 1, "12:00", "24.00", 2, { smoking: true, luggage: "small" }],
    [9, "dominique", "paris", "lyon", 1, "19:00", "22.50", 4, { pets: true, luggage: "medium" }],
    [10, "morgan", "paris", "lyon", 4, "08:30", "27.00", 3, { luggage: "large" }],
    [11, "charlie", "lyon", "marseille", 2, "10:00", "25.00", 3, { luggage: "medium" }],
    [12, "morgan", "lyon", "marseille", 5, "16:45", "23.00", 2, { luggage: "small" }],
    [13, "dominique", "saintEtienne", "lyon", 1, "07:15", "6.00", 3, { luggage: "small" }],
    [14, "charlie", "saintEtienne", "lyon", 1, "00:30", "5.00", 2, { luggage: "small" }],
    [15, "morgan", "toulouse", "bordeaux", 3, "11:00", "19.00", 4, { pets: true, luggage: "large" }],
    [16, "dominique", "nantes", "paris", 6, "08:00", "30.00", 3, { luggage: "medium" }],
];

/** Fixed id of the n-th demo trip. */
export const tripId = (n) => `d1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Ids of every demo trip, for --reset. */
export const DEMO_TRIP_IDS = PLAN.map(([n]) => tripId(n));

/**
 * The demo trips, dated from the loading day: they stay in the future for a week or so after loading.
 * @param {Date} now Loading instant
 * @returns {object[]} Rows of the trips table (snake_case columns, plain JS values)
 */
export function buildDemoTrips(now) {
    return PLAN.map(([n, driver, from, to, dayOffset, time, price, seats, options]) => {
        const origin = CITIES[from];
        const destination = CITIES[to];
        return {
            trip_id: tripId(n),
            driver_id: DRIVERS[driver],
            origin_city: origin.city,
            origin_key: cityKey(origin.city),
            origin_lat: origin.lat,
            origin_lon: origin.lon,
            destination_city: destination.city,
            destination_key: cityKey(destination.city),
            destination_lat: destination.lat,
            destination_lon: destination.lon,
            departure_time: parisTime(parisDayAfter(now, dayOffset), time),
            price,
            seats_total: seats,
            seats_left: seats,
            status: "planned",
            // Version of the trip, raised by every lightweight transaction on it (docs/bases/cassandra.md)
            version: FIRST_VERSION,
            pets: options.pets ?? false,
            smoking: options.smoking ?? false,
            luggage: options.luggage,
            created_at: now,
        };
    });
}
