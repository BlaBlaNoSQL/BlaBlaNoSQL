import { ApiError, request } from "./apiClient.js";

/**
 * Calls of the trip, search and booking routes of docs/api/api-rest.md: `GET /trips/search`, `GET /trips/:id`,
 * `POST /trips`, `GET /users/me/trips`, `POST /trips/:id/bookings`, `GET /trips/:id/bookings`,
 * `DELETE /bookings/:id` and `GET /users/me/bookings`. This file is the only one that knows the shape of their bodies.
 *
 * The contract does not describe those bodies yet, so what is read and sent here is a PROPOSAL, to be confirmed
 * by the API team. Field names follow the columns of the `trips` and `bookings` tables (database/schema.cql),
 * in camelCase like the authentication routes:
 * - Trip:    `{ id, originCity, destinationCity, departureTime, price, seatsTotal, seatsLeft, status, pets, smoking,
 *            driver: { id, firstName, lastName } }` (`departureTime`: ISO 8601, `price`: euros per seat);
 * - search:  query `from`, `to`, `date` (YYYY-MM-DD), `seatsMin`, `priceMax`, `sort` ("departure" or "price"),
 *            answer `{ trips: Trip[] }`;
 * - publish: sent `{ originCity, destinationCity, departureTime, price, seatsTotal, pets, smoking }`, answer the Trip;
 * - book:    sent `{ seats }`, answer the Booking (409 when there are not enough seats left);
 * - Booking: `{ id, seats, status, createdAt, trip: Trip }` (`status`: "pending", "confirmed" or "cancelled");
 * - passengers of a trip: `{ passengers: [{ bookingId, firstName, lastName, seats, status }] }`;
 * - my trips: `{ trips: Trip[] }`, my bookings: `{ bookings: Booking[] }`, cancel: answer 204;
 * - error codes: TRIP_NOT_FOUND, BOOKING_NOT_FOUND (404), OWN_TRIP, FORBIDDEN (403), ALREADY_BOOKED, NO_SEATS_LEFT (409).
 *
 * Still open with the API team: `price` as a JSON number (a Cassandra `decimal` is often sent as a string); the
 * `?limit=` and `?page=` pagination of the lists (docs/api/api-rest.md), not read here yet; the day of a search and
 * of a departure in the Europe/Paris time zone, as in database/schema.cql (the screens use the browser's).
 *
 * With `VITE_USE_MOCK_TRIPS=true` in development (never in a production build), the calls are answered by a fake
 * service (trips.mock.js) instead of the API.
 */

/**
 * @typedef {object} Driver
 * @property {string} id
 * @property {string} firstName
 * @property {string} lastName
 */

/**
 * @typedef {object} Trip
 * @property {string} id
 * @property {string} originCity
 * @property {string} destinationCity
 * @property {string} departureTime ISO 8601
 * @property {number} price Euros per seat
 * @property {number} seatsTotal
 * @property {number} seatsLeft
 * @property {string} status
 * @property {boolean} pets
 * @property {boolean} smoking
 * @property {Driver} driver
 */

/**
 * @typedef {"pending" | "confirmed" | "cancelled"} BookingStatus
 */

/**
 * @typedef {object} Booking
 * @property {string} id
 * @property {number} seats
 * @property {BookingStatus} status
 * @property {string} createdAt ISO 8601
 * @property {Trip} trip
 */

/**
 * @typedef {object} Passenger
 * @property {string} bookingId
 * @property {string} firstName
 * @property {string} lastName
 * @property {number} seats
 * @property {BookingStatus} status
 */

/**
 * @typedef {object} SearchParams
 * @property {string} from Departure city
 * @property {string} to Arrival city
 * @property {string} date Day of departure, YYYY-MM-DD
 * @property {number} [seatsMin]
 * @property {number} [priceMax]
 * @property {"departure" | "price"} [sort]
 */

// `import.meta.env.DEV` is false in a production build: the mock is then never reached, nor bundled
const USE_MOCK = import.meta.env.DEV && import.meta.env.VITE_USE_MOCK_TRIPS === "true";

/** @returns {Promise<typeof import("./trips.mock.js")>} The fake service, imported only when asked for */
function loadMock() {
    return import("./trips.mock.js");
}

/** @param {string} token @returns {{ Authorization: string }} */
function bearer(token) {
    return { Authorization: `Bearer ${token}` };
}

/** @param {unknown} value @returns {boolean} */
const isText = (value) => typeof value === "string" && value !== "";

/** @param {unknown} value @returns {boolean} */
const isCount = (value) => Number.isInteger(value) && value >= 0;

/**
 * Checks the shape of a trip sent by the API, so that an unexpected answer fails here rather than as a blank screen.
 * @param {any} body
 * @returns {Trip}
 * @throws {ApiError} "INVALID_RESPONSE" when a field is missing
 */
export function toTrip(body) {
    const { id, originCity, destinationCity, departureTime, price, seatsTotal, seatsLeft, status, driver } = body ?? {};
    const valid =
        [id, originCity, destinationCity, departureTime, status].every(isText) &&
        !Number.isNaN(Date.parse(departureTime)) &&
        typeof price === "number" &&
        isCount(seatsTotal) &&
        isCount(seatsLeft) &&
        isText(driver?.id) &&
        isText(driver?.firstName) &&
        typeof driver?.lastName === "string";
    if (!valid) throw new ApiError("INVALID_RESPONSE", "The API answered with a trip that misses a field");
    return {
        id,
        originCity,
        destinationCity,
        departureTime,
        price,
        seatsTotal,
        seatsLeft,
        status,
        pets: body.pets === true,
        smoking: body.smoking === true,
        driver: { id: driver.id, firstName: driver.firstName, lastName: driver.lastName },
    };
}

/**
 * @param {any} body
 * @returns {Booking}
 * @throws {ApiError} "INVALID_RESPONSE" when a field is missing
 */
export function toBooking(body) {
    const { id, seats, status, createdAt, trip } = body ?? {};
    if (!isText(id) || !isCount(seats) || !isText(status) || !isText(createdAt)) {
        throw new ApiError("INVALID_RESPONSE", "The API answered with a booking that misses a field");
    }
    return { id, seats, status, createdAt, trip: toTrip(trip) };
}

/**
 * @param {any} body
 * @param {string} key Name of the list in the body
 * @returns {any[]}
 */
function readList(body, key) {
    const list = body?.[key];
    if (!Array.isArray(list)) throw new ApiError("INVALID_RESPONSE", `The API answered without a "${key}" list`);
    return list;
}

/**
 * Finds the trips of a day between two cities.
 * @param {SearchParams} params
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Trip[]>}
 */
export async function searchTrips(params, { signal } = {}) {
    if (USE_MOCK) return (await loadMock()).searchTrips(params);

    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== "") query.set(key, String(value));
    }
    return readList(await request(`/trips/search?${query}`, { signal }), "trips").map(toTrip);
}

/**
 * @param {string} tripId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Trip>}
 * @throws {ApiError} 404 when the trip does not exist
 */
export async function getTrip(tripId, { signal } = {}) {
    if (USE_MOCK) return (await loadMock()).getTrip(tripId);

    return toTrip(await request(`/trips/${encodeURIComponent(tripId)}`, { signal }));
}

/**
 * Publishes a trip. Drivers only.
 * @param {string} token Access token
 * @param {{ originCity: string, destinationCity: string, departureTime: string, price: number, seatsTotal: number, pets: boolean, smoking: boolean }} trip
 * @returns {Promise<Trip>}
 * @throws {ApiError} 400 for invalid data, 403 when the person is not a driver
 */
export async function publishTrip(token, trip) {
    if (USE_MOCK) return (await loadMock()).publishTrip(token, trip);

    const body = await request("/trips", {
        method: "POST",
        headers: { ...bearer(token), "Content-Type": "application/json" },
        body: JSON.stringify(trip),
    });
    return toTrip(body);
}

/**
 * Trips published by the person logged in. Drivers only.
 * @param {string} token
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Trip[]>}
 */
export async function getMyTrips(token, { signal } = {}) {
    if (USE_MOCK) return (await loadMock()).getMyTrips(token);

    return readList(await request("/users/me/trips", { signal, headers: bearer(token) }), "trips").map(toTrip);
}

/**
 * Books seats on a trip.
 * @param {string} token
 * @param {string} tripId
 * @param {number} seats
 * @returns {Promise<Booking>}
 * @throws {ApiError} 403 on one's own trip, 409 when there are not enough seats left
 */
export async function bookTrip(token, tripId, seats) {
    if (USE_MOCK) return (await loadMock()).bookTrip(token, tripId, seats);

    const body = await request(`/trips/${encodeURIComponent(tripId)}/bookings`, {
        method: "POST",
        headers: { ...bearer(token), "Content-Type": "application/json" },
        body: JSON.stringify({ seats }),
    });
    return toBooking(body);
}

/**
 * @param {string} token
 * @param {string} bookingId
 * @returns {Promise<void>}
 */
export async function cancelBooking(token, bookingId) {
    if (USE_MOCK) return (await loadMock()).cancelBooking(token, bookingId);

    await request(`/bookings/${encodeURIComponent(bookingId)}`, { method: "DELETE", headers: bearer(token) });
}

/**
 * Bookings of the person logged in, most recent first.
 * @param {string} token
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Booking[]>}
 */
export async function getMyBookings(token, { signal } = {}) {
    if (USE_MOCK) return (await loadMock()).getMyBookings(token);

    return readList(await request("/users/me/bookings", { signal, headers: bearer(token) }), "bookings").map(toBooking);
}

/**
 * Passengers of a trip. Only for the driver who published it.
 * @param {string} token
 * @param {string} tripId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Passenger[]>}
 */
export async function getTripPassengers(token, tripId, { signal } = {}) {
    if (USE_MOCK) return (await loadMock()).getTripPassengers(token, tripId);

    const body = await request(`/trips/${encodeURIComponent(tripId)}/bookings`, { signal, headers: bearer(token) });
    return readList(body, "passengers").map((passenger) => {
        const { bookingId, firstName, lastName, seats, status } = passenger ?? {};
        const valid = [bookingId, firstName, status].every(isText) && typeof lastName === "string" && isCount(seats);
        if (!valid) {
            throw new ApiError("INVALID_RESPONSE", "The API answered with a passenger that misses a field");
        }
        return { bookingId, firstName, lastName, seats, status };
    });
}
