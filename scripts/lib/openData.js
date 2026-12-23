// From the journeys of the Registre de preuve de covoiturage to rows of the Cassandra tables (issue #12).
// The file has no driver, no passenger, no price and no number of seats offered: they are generated here, always the
// same way for the same journey, so that an import run again writes the same rows (database/open-data.md).
import { createHash } from "node:crypto";
import { FIRST_VERSION } from "../../backend/models/tripStatements.js";
import { cityKey } from "../../backend/utils/tripKeys.js";

/** Generated accounts: the drivers and the passengers are taken from these two pools, whatever the size of the sample. */
export const DRIVER_POOL = 1000;
export const PASSENGER_POOL = 4000;

/** Creation date of the generated accounts: fixed, so that the rows do not change from one import to the next. */
const ACCOUNTS_CREATED_AT = new Date("2022-07-01T00:00:00Z");
const PRICE_PER_KM = 0.08;
const MIN_PRICE = 2;
const LUGGAGE = ["small", "medium", "large"];

// Generated names, not people: each account gets one first name and one last name of these lists
const FIRST_NAMES = [
    "Alex", "Andrea", "Camille", "Charlie", "Claude", "Dominique", "Eden", "Elie", "Gabriel", "Jade",
    "Lou", "Louison", "Maxime", "Morgan", "Noa", "Pascal", "Sacha", "Sam", "Yael", "Zoe",
]; // prettier-ignore
const LAST_NAMES = [
    "Allee", "Bocage", "Bruyere", "Carrefour", "Chemin", "Colline", "Echangeur", "Etape", "Faubourg", "Gare",
    "Lisiere", "Navette", "Peage", "Plaine", "Relais", "Rocade", "Sentier", "Trajet", "Vallon", "Voie",
]; // prettier-ignore

function digest(text) {
    return createHash("sha256").update(`blablanosql-import:${text}`).digest();
}

/** Number drawn from a text, the same for the same text (48 bits). */
export function draw(text) {
    return digest(text).readUIntBE(0, 6);
}

/**
 * UUID of an imported row, drawn from its source key: version 8 (custom, RFC 9562), the same at every import.
 * @param {string} kind "trip", "booking", "driver" or "passenger"
 * @param {string} key Key in the source file, or number in a pool
 */
export function importId(kind, key) {
    const bytes = digest(`${kind}:${key}`).subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Sample of the trips of a file: the `limit` trips with the smallest draw of their trip_id. Spread over the whole
 * month, the same at every import of the same file, with every journey of the trips it keeps. Memory stays bounded:
 * at most twice `limit` trips are held at a time.
 * @param {number} limit
 */
export function createTripSample(limit) {
    const kept = new Map();
    let threshold = Infinity;

    function prune() {
        const ranked = [...kept.entries()].sort(([, a], [, b]) => a.rank - b.rank);
        for (const [tripId] of ranked.slice(limit)) kept.delete(tripId);
        threshold = ranked[limit - 1][1].rank;
    }

    return {
        /** @param {NonNullable<ReturnType<import("./rpcCsv.js").toJourney>>} journey */
        add(journey) {
            const rank = draw(`trip:${journey.tripId}`);
            if (rank > threshold) return;
            const trip = kept.get(journey.tripId) ?? { rank, journeys: new Map() };
            trip.journeys.set(journey.journeyId, journey);
            kept.set(journey.tripId, trip);
            if (kept.size >= 2 * limit) prune();
        },

        /** @returns {{ tripId: string, journeys: object[] }[]} The sample, smallest draw first */
        trips() {
            if (kept.size > limit) prune();
            return [...kept.entries()]
                .sort(([, a], [, b]) => a.rank - b.rank)
                .map(([tripId, { journeys }]) => ({ tripId, journeys: [...journeys.values()] }));
        },
    };
}

/** Keys of the two cities of a journey, or null when the API would refuse them (no letter, or the same city twice). */
function routeKeys(journey) {
    try {
        const originKey = cityKey(journey.origin.city);
        const destinationKey = cityKey(journey.destination.city);
        return originKey === destinationKey ? null : { originKey, destinationKey };
    } catch {
        return null; // No Latin letter nor digit in a city name: no partition key
    }
}

/**
 * Whether a journey can become a trip of the application: POST /trips refuses a departure and an arrival in the same
 * city (backend/middlewares/validateTrip.js), and a city without a Latin letter has no key. Checked before sampling,
 * so that the sample is made of usable trips only.
 */
export const isUsable = (journey) => routeKeys(journey) !== null;

function account(role, index) {
    const pool = role === "conducteur" ? "driver" : "passenger";
    const label = role === "conducteur" ? "conducteur" : "passager";
    return {
        user_id: importId(pool, String(index)),
        email: `import.${label}.${String(index).padStart(4, "0")}@example.test`,
        role,
        first_name: FIRST_NAMES[index % FIRST_NAMES.length],
        last_name: LAST_NAMES[Math.floor(index / FIRST_NAMES.length) % LAST_NAMES.length],
        created_at: ACCOUNTS_CREATED_AT,
    };
}

/** Price of a trip from its distance in metres: 8 cents a kilometre, rounded to 50 cents, 2 € at least. */
export function priceOf(distance) {
    const price = Math.max(MIN_PRICE, Math.round(((distance ?? 0) / 1000) * PRICE_PER_KM * 2) / 2);
    return price.toFixed(2);
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * Rows of one sampled trip: the earliest journey gives the departure and the two cities, the passengers are the
 * journeys of the trip. Past trips: status done, every booking confirmed.
 * @returns {{ trip: object, bookings: object[], accounts: object[] } | null} null when the earliest journey is not usable
 */
export function buildTrip({ tripId, journeys }) {
    const ordered = [...journeys].sort((a, b) => a.departure - b.departure || a.journeyId.localeCompare(b.journeyId));
    const first = ordered[0];
    const keys = routeKeys(first);
    if (!keys) return null;
    const { originKey, destinationKey } = keys;

    const seed = draw(`trip:${tripId}`);
    const driver = account("conducteur", seed % DRIVER_POOL);
    const id = importId("trip", tripId);
    const createdAt = new Date(first.departure.getTime() - (1 + (seed % 6)) * DAY);

    const taken = new Set();
    const bookings = [];
    const accounts = [driver];
    for (const journey of ordered) {
        let index = draw(`journey:${journey.journeyId}`) % PASSENGER_POOL;
        while (taken.has(index)) index = (index + 1) % PASSENGER_POOL; // One row per passenger and trip
        taken.add(index);
        const passenger = account("passager", index);
        accounts.push(passenger);
        const bookedAt = createdAt.getTime() + (draw(`booked:${journey.journeyId}`) % (12 * 60)) * MINUTE;
        bookings.push({
            booking_id: importId("booking", journey.journeyId),
            trip_id: id,
            user_id: passenger.user_id,
            first_name: passenger.first_name,
            last_name: passenger.last_name,
            seats: journey.seats,
            status: "confirmed",
            created_at: new Date(Math.min(bookedAt, first.departure.getTime() - MINUTE)),
        });
    }

    const booked = bookings.reduce((sum, booking) => sum + booking.seats, 0);
    const seatsTotal = booked + (seed % 3);
    const trip = {
        trip_id: id,
        driver_id: driver.user_id,
        origin_city: first.origin.city,
        origin_key: originKey,
        origin_lat: first.origin.lat,
        origin_lon: first.origin.lon,
        destination_city: first.destination.city,
        destination_key: destinationKey,
        destination_lat: first.destination.lat,
        destination_lon: first.destination.lon,
        departure_time: first.departure,
        price: priceOf(first.distance),
        seats_total: seatsTotal,
        seats_left: seatsTotal - booked,
        status: "done",
        version: FIRST_VERSION,
        pets: seed % 5 === 0,
        smoking: seed % 10 === 0,
        luggage: LUGGAGE[seed % LUGGAGE.length],
        created_at: createdAt,
    };
    return { trip, bookings, accounts };
}

/**
 * Rows of the whole sample.
 * @param {{ tripId: string, journeys: object[] }[]} sample From createTripSample
 * @returns {{ users: object[], trips: object[], bookings: object[], skipped: number }}
 */
export function buildImport(sample) {
    const users = new Map();
    const trips = [];
    const bookings = [];
    let skipped = 0;
    for (const group of sample) {
        const built = buildTrip(group);
        if (!built) {
            skipped += 1;
            continue;
        }
        trips.push(built.trip);
        bookings.push(...built.bookings);
        for (const user of built.accounts) users.set(user.user_id, user);
    }
    return { users: [...users.values()], trips, bookings, skipped };
}
