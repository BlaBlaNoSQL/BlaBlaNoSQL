import { request } from "./apiClient.js";
import { findCity } from "./cities.service.js";
import { USE_MOCK_TRIPS as USE_MOCK, bearer, invalid, isCount, isDate, isText, readItems } from "./responses.js";

/**
 * Calls of the trip, search and booking routes, as described in docs/api/api-rest.md (detailed contract of v0.3):
 * `GET /trips/search`, `GET /trips/:id`, `POST /trips`, `PUT /trips/:id`, `DELETE /trips/:id`, `GET /users/me/trips`,
 * `POST /trips/:id/bookings`,
 * `DELETE /bookings/:id`, `GET /users/me/bookings` and `GET /trips/:id/bookings` (v0.4: with the coordinates of the
 * cities and the driver's average rating when the contract gives them). This file is the only one that
 * knows the shape of their bodies: the screens get the Trip, Booking and Passenger objects described below.
 *
 * Gaps of the contract, to settle with the API team (until then, nothing is invented here):
 * - `GET /trips/:id` and the `trip` of `GET /users/me/bookings` give `driverId` without a name: the name is then
 *   unknown (`driver.name` is null) until they give `driver: { id, name }` as `GET /trips/search` does; nor do they
 *   give the driver's rating, which the trip page then reads with `GET /users/:id/rating`;
 * - pagination (`?limit=`, `?page=` or a cursor) is not settled: only the first page of each list is read;
 * - booking one's own trip answers 403 without an error code.
 *
 * With `VITE_USE_MOCK_TRIPS=true` in development (never in a production build), the bodies come from a fake service
 * (trips.mock.js) that answers like the contract, and are read by the same code as the API's (see responses.js).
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
 * @property {string} status "planned", "in_progress", "done" or "cancelled" (list still to be confirmed by the API)
 * @property {boolean} pets
 * @property {boolean} smoking
 * @property {Point | null} origin Coordinates of the departure city, null when the route does not give them
 * @property {Point | null} destination Coordinates of the arrival city, null when the route does not give them
 * @property {{ id: string | null, name: string | null, rating: import("./reviews.service.js").Rating | null }} driver
 *   Each part null when the route does not give it (only `GET /trips/search` gives the name and the rating)
 */

/** @typedef {{ lat: number, lon: number }} Point WGS 84 */

/** @typedef {"pending" | "confirmed" | "cancelled"} BookingStatus */

/**
 * @typedef {object} Booking
 * @property {string} id
 * @property {string} tripId
 * @property {number} seats
 * @property {BookingStatus} status
 * @property {string} createdAt ISO 8601
 * @property {Trip | null} trip Null when the trip has been deleted (or is not sent, as by `POST /trips/:id/bookings`)
 */

/**
 * A confirmed booking of a trip, as its driver sees it.
 * @typedef {object} Passenger
 * @property {string} bookingId
 * @property {string} userId
 * @property {string} firstName
 * @property {string} lastName
 * @property {number} seats
 */

/**
 * @typedef {object} SearchParams
 * @property {string} from Departure city
 * @property {string} to Arrival city
 * @property {string} date Day of departure, YYYY-MM-DD (Paris time for the API)
 * @property {number} [seatsMin]
 * @property {number} [priceMax]
 * @property {"departure" | "price"} [sort]
 */

/** @returns {Promise<typeof import("./trips.mock.js")>} The fake service, imported only when asked for */
function loadMock() {
    return import("./trips.mock.js");
}

/** @param {any} place `{ city, lat, lon }` @returns {Point | null} Null when the route does not give the coordinates */
function toPoint(place) {
    const { lat, lon } = place ?? {};
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

/**
 * Reads a trip, whichever route sent it: detail (`origin`, `destination`, `driverId`, `options`), search result
 * (the same with `driver: { id, name, rating, ratingCount }`) or list of one's published trips (`originCity`,
 * `destinationCity`). An unexpected answer fails here rather than as a blank screen.
 * @param {any} body
 * @returns {Trip}
 */
export function toTrip(body) {
    const { id, departureTime, price, seatsTotal, seatsLeft, status, driver, driverId, options } = body ?? {};
    const originCity = body?.origin?.city ?? body?.originCity;
    const destinationCity = body?.destination?.city ?? body?.destinationCity;
    const valid =
        [id, originCity, destinationCity, status].every(isText) &&
        isDate(departureTime) &&
        typeof price === "number" &&
        isCount(seatsTotal) &&
        isCount(seatsLeft) &&
        (driver == null || isText(driver.id));
    if (!valid) throw invalid("a trip");
    return {
        id,
        originCity,
        destinationCity,
        origin: toPoint(body.origin),
        destination: toPoint(body.destination),
        departureTime,
        price,
        seatsTotal,
        seatsLeft,
        status,
        pets: options?.pets === true,
        smoking: options?.smoking === true,
        driver: driver
            ? {
                  id: driver.id,
                  name: isText(driver.name) ? driver.name : null,
                  rating: toRating(driver.rating, driver.ratingCount),
              }
            : { id: isText(driverId) ? driverId : null, name: null, rating: null },
    };
}

/**
 * @param {unknown} average
 * @param {unknown} count
 * @returns {import("./reviews.service.js").Rating | null} Null when the route does not give it
 */
function toRating(average, count) {
    if (!isCount(count)) return null;
    return { average: count > 0 && Number.isFinite(average) ? average : null, count };
}

/**
 * @param {any} body
 * @returns {Booking}
 */
export function toBooking(body) {
    const { id, tripId, seats, status, createdAt, trip } = body ?? {};
    if (![id, tripId, status, createdAt].every(isText) || !isCount(seats)) throw invalid("a booking");
    return { id, tripId, seats, status, createdAt, trip: trip ? toTrip(trip) : null };
}

/**
 * @param {any} body
 * @returns {Passenger}
 */
function toPassenger(body) {
    const { bookingId, userId, firstName, lastName, seats } = body ?? {};
    if (![bookingId, userId, firstName].every(isText) || typeof lastName !== "string" || !isCount(seats)) {
        throw invalid("a passenger");
    }
    return { bookingId, userId, firstName, lastName, seats };
}

/**
 * Finds the trips of a day between two cities.
 * @param {SearchParams} params
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Trip[]>}
 */
export async function searchTrips({ from, to, date, seatsMin, priceMax, sort }, { signal } = {}) {
    const query = new URLSearchParams({ from, to, date, sort: sort === "price" ? "price" : "departureTime" });
    if (seatsMin !== undefined) query.set("seatsMin", String(seatsMin));
    if (priceMax !== undefined) query.set("priceMax", String(priceMax));

    const body = USE_MOCK
        ? await (await loadMock()).searchTrips(query)
        : await request(`/trips/search?${query}`, { signal });
    return readItems(body).map(toTrip);
}

/**
 * @param {string} tripId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Trip>}
 * @throws {ApiError} 404 when the trip does not exist
 */
export async function getTrip(tripId, { signal } = {}) {
    const body = USE_MOCK
        ? await (await loadMock()).getTrip(tripId)
        : await request(`/trips/${encodeURIComponent(tripId)}`, { signal });
    return toTrip(body);
}

/**
 * Publishes a trip. Drivers only.
 * @param {string} token Access token
 * @param {{ originCity: string, destinationCity: string, departureTime: string, price: number, seatsTotal: number, pets: boolean, smoking: boolean }} trip
 * @returns {Promise<Trip>}
 * @throws {ApiError} 400 for invalid data, 403 when the person is not a driver, or an error of findCity
 */
export async function publishTrip(
    token,
    { originCity, destinationCity, departureTime, price, seatsTotal, pets, smoking },
) {
    // The contract asks for the coordinates of each city. The mocks need none: they work offline
    const [origin, destination] = USE_MOCK
        ? [{ city: originCity }, { city: destinationCity }]
        : await Promise.all([findCity(originCity), findCity(destinationCity)]);
    const sent = {
        origin,
        destination,
        departureTime,
        price,
        seatsTotal,
        options: { pets, smoking },
    };
    const body = USE_MOCK
        ? await (await loadMock()).publishTrip(token, sent)
        : await request("/trips", {
              method: "POST",
              headers: { ...bearer(token), "Content-Type": "application/json" },
              body: JSON.stringify(sent),
          });
    return toTrip(body);
}

/**
 * Edits a published trip. Its driver only.
 * @param {string} token
 * @param {string} tripId
 * @param {{ departureTime?: string, price?: number, seatsTotal?: number, pets?: boolean, smoking?: boolean }} changes
 *   Only the fields that change, one at least
 * @returns {Promise<Trip>} The updated trip
 * @throws {ApiError} 400 for invalid data, 403 on someone else's trip, 404, 409 with fewer seats than already booked
 */
export async function updateTrip(token, tripId, { pets, smoking, ...fields }) {
    // Only the options that change: the API keeps the others, among them `luggage`, which the form does not know
    const options = { ...(pets !== undefined && { pets }), ...(smoking !== undefined && { smoking }) };
    const sent = Object.keys(options).length > 0 ? { ...fields, options } : fields;
    const body = USE_MOCK
        ? await (await loadMock()).updateTrip(token, tripId, sent)
        : await request(`/trips/${encodeURIComponent(tripId)}`, {
              method: "PUT",
              headers: { ...bearer(token), "Content-Type": "application/json" },
              body: JSON.stringify(sent),
          });
    return toTrip(body);
}

/**
 * Deletes a published trip for good. Its driver only (or an admin).
 * @param {string} token
 * @param {string} tripId
 * @returns {Promise<void>}
 * @throws {ApiError} 403 on someone else's trip, 404
 */
export async function deleteTrip(token, tripId) {
    if (USE_MOCK) return (await loadMock()).deleteTrip(token, tripId);

    await request(`/trips/${encodeURIComponent(tripId)}`, { method: "DELETE", headers: bearer(token) });
}

/**
 * Trips published by the person logged in. Drivers only.
 * @param {string} token
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Trip[]>}
 */
export async function getMyTrips(token, { signal } = {}) {
    const body = USE_MOCK
        ? await (await loadMock()).getMyTrips(token)
        : await request("/users/me/trips", { signal, headers: bearer(token) });
    return readItems(body).map(toTrip);
}

/**
 * Books seats on a trip. The answer does not carry the trip: its seats left are to be updated by the caller.
 * @param {string} token
 * @param {string} tripId
 * @param {number} seats
 * @returns {Promise<Booking>}
 * @throws {ApiError} 403 on one's own trip, 409 when there are not enough seats left or the trip is already booked
 */
export async function bookTrip(token, tripId, seats) {
    const body = USE_MOCK
        ? await (await loadMock()).bookTrip(token, tripId, { seats })
        : await request(`/trips/${encodeURIComponent(tripId)}/bookings`, {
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
    const body = USE_MOCK
        ? await (await loadMock()).getMyBookings(token)
        : await request("/users/me/bookings", { signal, headers: bearer(token) });
    return readItems(body).map(toBooking);
}

/**
 * Confirmed bookings of a trip. Its driver only.
 * @param {string} token
 * @param {string} tripId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Passenger[]>}
 */
export async function getTripPassengers(token, tripId, { signal } = {}) {
    const body = USE_MOCK
        ? await (await loadMock()).getTripPassengers(token, tripId)
        : await request(`/trips/${encodeURIComponent(tripId)}/bookings`, { signal, headers: bearer(token) });
    return readItems(body).map(toPassenger);
}
