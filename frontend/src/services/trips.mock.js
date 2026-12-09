import { ApiError } from "./apiClient.js";
import { getMe as getMockUser } from "./auth.mock.js";

/**
 * FAKE trip and booking service, used instead of the API when VITE_USE_MOCK_TRIPS=true (see trips.service.js).
 * It answers with the same shapes and the same errors as the proposal documented there. Everything lives in memory
 * only: a page reload brings the demo trips back and forgets what was published or booked. Never meant for production.
 */

const DELAY_MS = 400;

const wait = () => new Promise((resolve) => setTimeout(resolve, DELAY_MS));

/** Demo drivers. Thomas is also a mock account (auth.mock.js), to try the driver's side. */
const DRIVERS = {
    thomas: { id: "mock-driver-1", firstName: "Thomas", lastName: "Renard" },
    sarah: { id: "mock-driver-2", firstName: "Sarah", lastName: "Lemoine" },
    karim: { id: "mock-driver-3", firstName: "Karim", lastName: "Benali" },
    julie: { id: "mock-driver-4", firstName: "Julie", lastName: "Morel" },
};

/**
 * @param {number} daysFromToday
 * @param {string} time HH:MM, local time
 * @returns {string} ISO 8601
 */
function departureIn(daysFromToday, time) {
    const [hours, minutes] = time.split(":").map(Number);
    const date = new Date();
    date.setDate(date.getDate() + daysFromToday);
    date.setHours(hours, minutes, 0, 0);
    return date.toISOString();
}

let nextId = 1;
const newId = (prefix) => `mock-${prefix}-${nextId++}`;

/** @returns {import("./trips.service.js").Trip} */
function demoTrip(driver, originCity, destinationCity, days, time, price, seatsTotal, seatsLeft, options = {}) {
    return {
        id: newId("trip"),
        originCity,
        destinationCity,
        departureTime: departureIn(days, time),
        price,
        seatsTotal,
        seatsLeft,
        status: "active",
        pets: options.pets ?? false,
        smoking: options.smoking ?? false,
        driver,
    };
}

/** @type {import("./trips.service.js").Trip[]} */
const trips = [
    demoTrip(DRIVERS.thomas, "Limoges", "Bordeaux", 1, "07:10", 18, 4, 2),
    demoTrip(DRIVERS.sarah, "Limoges", "Bordeaux", 1, "08:30", 20, 3, 1, { pets: true }),
    demoTrip(DRIVERS.karim, "Limoges", "Bordeaux", 1, "13:00", 17, 3, 3),
    demoTrip(DRIVERS.julie, "Limoges", "Bordeaux", 1, "18:15", 19, 3, 0),
    demoTrip(DRIVERS.thomas, "Limoges", "Clermont-Ferrand", 3, "09:00", 22, 3, 1),
    demoTrip(DRIVERS.thomas, "Limoges", "Paris", 10, "08:00", 35, 4, 4),
    demoTrip(DRIVERS.sarah, "Bordeaux", "Limoges", 2, "17:45", 18, 3, 2, { smoking: true }),
    demoTrip(DRIVERS.karim, "Limoges", "Poitiers", 2, "17:45", 12, 4, 3),
    demoTrip(DRIVERS.julie, "Paris", "Lyon", 1, "07:30", 32, 3, 2),
];

/**
 * @typedef {object} StoredBooking
 * @property {string} id
 * @property {string} tripId
 * @property {{ id: string, firstName: string, lastName: string }} user
 * @property {number} seats
 * @property {import("./trips.service.js").BookingStatus} status
 * @property {string} createdAt
 */

/** @type {StoredBooking[]} Demo passengers, so that a driver sees bookings on the trips already full */
const bookings = [
    { tripId: trips[0].id, user: { id: "mock-p-1", firstName: "Léa", lastName: "Dubois" }, seats: 1 },
    { tripId: trips[0].id, user: { id: "mock-p-2", firstName: "Adrien", lastName: "Martin" }, seats: 1 },
    { tripId: trips[4].id, user: { id: "mock-p-3", firstName: "Nora", lastName: "Petit" }, seats: 2 },
].map((booking) => ({ ...booking, id: newId("booking"), status: "confirmed", createdAt: new Date().toISOString() }));

/** Same normalisation as the API should do on city names: no accents, no case, no spaces around. */
const cityKey = (city) =>
    city
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .trim()
        .toLowerCase();

/** @param {string} iso @returns {string} YYYY-MM-DD of the local day */
function localDay(iso) {
    const date = new Date(iso);
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Who the token belongs to. A mock token (auth.mock.js) gives the full account; a real JWT, when only the trips
 * are mocked, gives its `sub` and `role` (read without checking the signature: mock only).
 * @param {string} token
 * @returns {Promise<{ id: string, firstName: string, lastName: string, role: string }>}
 */
async function userOf(token) {
    if (token?.startsWith("mock-token:")) return getMockUser(token);
    try {
        const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
        return { id: String(payload.sub), firstName: "Vous", lastName: "", role: String(payload.role) };
    } catch {
        throw new ApiError("UNAUTHORIZED", "Unknown token", 401);
    }
}

/** @param {string} tripId */
function findTrip(tripId) {
    const trip = trips.find(({ id }) => id === tripId);
    if (!trip) throw new ApiError("TRIP_NOT_FOUND", "No trip with this id", 404);
    return trip;
}

/** @param {StoredBooking} booking @returns {import("./trips.service.js").Booking} */
function toBooking({ id, seats, status, createdAt, tripId }) {
    return { id, seats, status, createdAt, trip: { ...findTrip(tripId) } };
}

/** @param {import("./trips.service.js").SearchParams} params */
export async function searchTrips({ from, to, date, seatsMin = 1, priceMax, sort = "departure" }) {
    await wait();
    const found = trips.filter(
        (trip) =>
            trip.status === "active" &&
            cityKey(trip.originCity) === cityKey(from) &&
            cityKey(trip.destinationCity) === cityKey(to) &&
            localDay(trip.departureTime) === date &&
            // A full trip is still listed, marked "Complet" (mock-up 02), whatever the number of seats asked for
            (trip.seatsLeft === 0 || trip.seatsLeft >= seatsMin) &&
            (priceMax === undefined || trip.price <= priceMax),
    );
    const byDeparture = (a, b) => a.departureTime.localeCompare(b.departureTime);
    found.sort(sort === "price" ? (a, b) => a.price - b.price || byDeparture(a, b) : byDeparture);
    return found.map((trip) => ({ ...trip }));
}

/** @param {string} tripId */
export async function getTrip(tripId) {
    await wait();
    return { ...findTrip(tripId) };
}

export async function publishTrip(
    token,
    { originCity, destinationCity, departureTime, price, seatsTotal, pets, smoking },
) {
    await wait();
    const user = await userOf(token);
    if (user.role !== "conducteur") throw new ApiError("FORBIDDEN", "Drivers only", 403);
    const trip = {
        id: newId("trip"),
        originCity: originCity.trim(),
        destinationCity: destinationCity.trim(),
        departureTime,
        price,
        seatsTotal,
        seatsLeft: seatsTotal,
        status: "active",
        pets,
        smoking,
        driver: { id: user.id, firstName: user.firstName, lastName: user.lastName },
    };
    trips.push(trip);
    return { ...trip };
}

export async function getMyTrips(token) {
    await wait();
    const user = await userOf(token);
    if (user.role !== "conducteur") throw new ApiError("FORBIDDEN", "Drivers only", 403);
    return trips
        .filter((trip) => trip.driver.id === user.id)
        .sort((a, b) => b.departureTime.localeCompare(a.departureTime))
        .map((trip) => ({ ...trip }));
}

export async function bookTrip(token, tripId, seats) {
    await wait();
    const user = await userOf(token);
    const trip = findTrip(tripId);
    if (trip.driver.id === user.id) throw new ApiError("OWN_TRIP", "A driver cannot book their own trip", 403);
    if (!Number.isInteger(seats) || seats < 1) throw new ApiError("VALIDATION_ERROR", "seats must be 1 or more", 400);
    const alreadyBooked = bookings.some(
        (b) => b.tripId === tripId && b.user.id === user.id && b.status !== "cancelled",
    );
    if (alreadyBooked) throw new ApiError("ALREADY_BOOKED", "This trip is already booked by this person", 409);
    if (trip.seatsLeft < seats) throw new ApiError("NO_SEATS_LEFT", "Not enough seats left", 409);

    trip.seatsLeft -= seats;
    const booking = {
        id: newId("booking"),
        tripId,
        user: { id: user.id, firstName: user.firstName, lastName: user.lastName },
        seats,
        status: "confirmed",
        createdAt: new Date().toISOString(),
    };
    bookings.push(booking);
    return toBooking(booking);
}

export async function cancelBooking(token, bookingId) {
    await wait();
    const user = await userOf(token);
    const booking = bookings.find(({ id }) => id === bookingId);
    if (!booking) throw new ApiError("BOOKING_NOT_FOUND", "No booking with this id", 404);
    if (booking.user.id !== user.id) throw new ApiError("FORBIDDEN", "Not the owner of this booking", 403);
    if (booking.status === "cancelled") return;
    booking.status = "cancelled";
    findTrip(booking.tripId).seatsLeft += booking.seats;
}

export async function getMyBookings(token) {
    await wait();
    const user = await userOf(token);
    return bookings
        .filter((booking) => booking.user.id === user.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(toBooking);
}

export async function getTripPassengers(token, tripId) {
    await wait();
    const user = await userOf(token);
    if (findTrip(tripId).driver.id !== user.id) throw new ApiError("FORBIDDEN", "Only the driver of the trip", 403);
    return bookings
        .filter((booking) => booking.tripId === tripId && booking.status !== "cancelled")
        .map(({ id, user: { firstName, lastName }, seats, status }) => ({
            bookingId: id,
            firstName,
            lastName,
            seats,
            status,
        }));
}
