// Fixtures of the user load test (issue #40): generated trips and users, with fixed ids so that the clean-up only
// ever removes them. No real person: the users have no password (no login is possible) and a reserved e-mail domain.

import { FIRST_VERSION } from "../../backend/models/tripStatements.js";
import { cityKey, parisDayAfter, parisTime } from "../../backend/utils/tripKeys.js";
import { DRIVERS } from "./demoTrips.js";
import { loadTripId, RACE_TRIP_ID, userEmail, userId } from "./userLoad.js";

/**
 * Cities reserved to the test: the demo trips (seed:trips) and the real trips of a development database never use these
 * names, so that a search of the scenario can only find, and book, trips of the test. Coordinates are those of real
 * cities, no one lives at these names.
 */
const CITIES = {
    alpha: { city: "Test-Alpha", lat: 48.8566, lon: 2.3522 },
    bravo: { city: "Test-Bravo", lat: 45.764, lon: 4.8357 },
    charlie: { city: "Test-Charlie", lat: 43.2965, lon: 5.3698 },
    delta: { city: "Test-Delta", lat: 45.8336, lon: 1.2611 },
    echo: { city: "Test-Echo", lat: 44.8378, lon: -0.5792 },
    foxtrot: { city: "Test-Foxtrot", lat: 47.2184, lon: -1.5536 },
};

/** Name of a city of the test, as the trips and the searches write it. */
export const cityName = (key) => CITIES[key].city;

/** Axes of the generated trips: the searches of the scenario use them too. */
export const AXES = Object.freeze([
    ["alpha", "bravo"],
    ["bravo", "charlie"],
    ["delta", "echo"],
    ["charlie", "echo"],
]);
/** Days after the loading day that carry trips and that the searches ask for. */
export const DAY_OFFSETS = Object.freeze([1, 2, 3]);

/** Seats of a bulk trip: far above what the users book, so that the scenario never sells a trip out. */
export const BULK_SEATS = 5000;

const DRIVER_IDS = Object.values(DRIVERS);

function row({ id, driver, from, to, day, time, price, seats, now }) {
    const origin = CITIES[from];
    const destination = CITIES[to];
    return {
        trip_id: id,
        driver_id: driver,
        origin_city: origin.city,
        origin_key: cityKey(origin.city),
        origin_lat: origin.lat,
        origin_lon: origin.lon,
        destination_city: destination.city,
        destination_key: cityKey(destination.city),
        destination_lat: destination.lat,
        destination_lon: destination.lon,
        departure_time: parisTime(day, time),
        price,
        seats_total: seats,
        seats_left: seats,
        status: "planned",
        version: FIRST_VERSION,
        pets: false,
        smoking: false,
        luggage: "medium",
        created_at: now,
    };
}

/**
 * Bulk trips of the scenario, spread over the axes, the days and the hours of the day.
 * @param {Date} now Loading instant
 * @param {number} count
 */
export function buildBulkTrips(now, count) {
    return Array.from({ length: count }, (_, i) => {
        const [from, to] = AXES[i % AXES.length];
        const day = parisDayAfter(now, DAY_OFFSETS[Math.floor(i / AXES.length) % DAY_OFFSETS.length]);
        const hour = String(6 + (i % 14)).padStart(2, "0");
        return row({
            id: loadTripId(i + 1),
            driver: DRIVER_IDS[i % DRIVER_IDS.length],
            from,
            to,
            day,
            time: `${hour}:00`,
            price: String(10 + (i % 5) * 7),
            seats: BULK_SEATS,
            now,
        });
    });
}

/** The trip the users fight for in the race for the last seats. */
export function buildRaceTrip(now, seats) {
    return row({
        id: RACE_TRIP_ID,
        driver: DRIVER_IDS[0],
        from: "alpha",
        to: "foxtrot",
        day: parisDayAfter(now, 1),
        time: "09:00",
        price: "25.00",
        seats,
        now,
    });
}

/** Users of the test: ids, e-mails, names. The hash is no bcrypt hash: nobody can log in with these accounts. */
export function buildUsers(count, now) {
    return Array.from({ length: count }, (_, i) => ({
        user_id: userId(i + 1),
        email: userEmail(i + 1),
        password_hash: "load-test-no-login",
        first_name: `Load${i + 1}`,
        last_name: "Test",
        created_at: now,
    }));
}
