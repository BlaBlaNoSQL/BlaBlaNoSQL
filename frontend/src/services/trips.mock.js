import { ApiError } from "./apiClient.js";
import { getMe as getMockUser } from "./auth.mock.js";

/**
 * FAKE trip and booking service, used instead of the API when VITE_USE_MOCK_TRIPS=true (see trips.service.js).
 * It answers with the bodies and the errors of the contract (docs/api/api-rest.md), which trips.service.js then reads
 * as it reads the API's. Everything lives in memory only: a page reload brings the demo trips back and forgets what
 * was published or booked. Never meant for production.
 */

const DELAY_MS = 400;

const wait = () => new Promise((resolve) => setTimeout(resolve, DELAY_MS));

/** Names of the people known here, by id. Thomas is also a mock account (auth.mock.js), to try the driver's side. */
const people = new Map([
    ["mock-driver-1", { firstName: "Thomas", lastName: "Renard" }],
    ["mock-driver-2", { firstName: "Sarah", lastName: "Lemoine" }],
    ["mock-driver-3", { firstName: "Karim", lastName: "Benali" }],
    ["mock-driver-4", { firstName: "Julie", lastName: "Morel" }],
    ["mock-p-1", { firstName: "Léa", lastName: "Dubois" }],
    ["mock-p-2", { firstName: "Adrien", lastName: "Martin" }],
    ["mock-p-3", { firstName: "Nora", lastName: "Petit" }],
]);

/** Coordinates of the demo cities (WGS 84), as the contract sends them with each city. */
const PLACES = {
    Limoges: { city: "Limoges", lat: 45.8336, lon: 1.2611 },
    Bordeaux: { city: "Bordeaux", lat: 44.8378, lon: -0.5792 },
    "Clermont-Ferrand": { city: "Clermont-Ferrand", lat: 45.7772, lon: 3.087 },
    Paris: { city: "Paris", lat: 48.8566, lon: 2.3522 },
    Poitiers: { city: "Poitiers", lat: 46.5802, lon: 0.3404 },
    Lyon: { city: "Lyon", lat: 45.764, lon: 4.8357 },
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

/** A trip stored as `GET /trips/:id` gives it. */
function demoTrip(driverId, origin, destination, days, time, price, seatsTotal, seatsLeft, options = {}) {
    return {
        id: newId("trip"),
        driverId,
        origin: PLACES[origin],
        destination: PLACES[destination],
        departureTime: departureIn(days, time),
        price,
        seatsTotal,
        seatsLeft,
        status: "planned",
        options: { pets: options.pets ?? false, smoking: options.smoking ?? false, luggage: "medium" },
        createdAt: new Date().toISOString(),
    };
}

const trips = [
    demoTrip("mock-driver-1", "Limoges", "Bordeaux", 1, "07:10", 18, 4, 2),
    demoTrip("mock-driver-2", "Limoges", "Bordeaux", 1, "08:30", 20, 3, 1, { pets: true }),
    demoTrip("mock-driver-3", "Limoges", "Bordeaux", 1, "13:00", 17, 3, 3),
    demoTrip("mock-driver-4", "Limoges", "Bordeaux", 1, "18:15", 19, 3, 0),
    demoTrip("mock-driver-1", "Limoges", "Clermont-Ferrand", 3, "09:00", 22, 3, 1),
    demoTrip("mock-driver-1", "Limoges", "Paris", 10, "08:00", 35, 4, 4),
    demoTrip("mock-driver-2", "Bordeaux", "Limoges", 2, "17:45", 18, 3, 2, { smoking: true }),
    demoTrip("mock-driver-3", "Limoges", "Poitiers", 2, "17:45", 12, 4, 3),
    demoTrip("mock-driver-4", "Paris", "Lyon", 1, "07:30", 32, 3, 2),
];

/** Bookings stored as `POST /trips/:id/bookings` gives them. Demo passengers, so that a driver sees some. */
const bookings = [
    { tripId: trips[0].id, userId: "mock-p-1", seats: 1 },
    { tripId: trips[0].id, userId: "mock-p-2", seats: 1 },
    { tripId: trips[4].id, userId: "mock-p-3", seats: 2 },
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

/** @param {string} id @returns {string} e.g. "Thomas R." (the contract does not say which form `name` takes) */
function nameOf(id) {
    const person = people.get(id);
    return person ? `${person.firstName} ${person.lastName.charAt(0)}.`.trim() : "Conducteur";
}

/**
 * Who the token belongs to. A mock token (auth.mock.js) gives the full account; a real JWT, when only the trips
 * are mocked, gives its `sub` and `role` (read without checking the signature: mock only).
 * @param {string} token
 * @returns {Promise<{ id: string, firstName: string, lastName: string, role: string }>}
 */
async function userOf(token) {
    let user;
    if (token?.startsWith("mock-token:")) {
        user = await getMockUser(token);
    } else {
        try {
            const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
            user = { id: String(payload.sub), firstName: "Vous", lastName: "", role: String(payload.role) };
        } catch {
            throw new ApiError("UNAUTHORIZED", "Unknown token", 401);
        }
    }
    if (!people.has(user.id)) people.set(user.id, { firstName: user.firstName, lastName: user.lastName });
    return user;
}

/** @param {string} tripId */
function findTrip(tripId) {
    const trip = trips.find(({ id }) => id === tripId);
    if (!trip) throw new ApiError("TRIP_NOT_FOUND", "No trip with this id", 404);
    return trip;
}

/** @returns {object} A copy, so that the screens never change what is stored here */
const copy = (value) => structuredClone(value);

/** A result of `GET /trips/search`: the detail without `driverId` and `createdAt`, with the driver. */
function searchItem(trip) {
    const { driverId, ...item } = copy(trip);
    delete item.createdAt;
    return { ...item, driver: { id: driverId, name: nameOf(driverId), rating: null, ratingCount: 0 } };
}

/** @param {URLSearchParams} query Parameters of `GET /trips/search` */
export async function searchTrips(query) {
    await wait();
    const seatsMin = Number(query.get("seatsMin") ?? 1);
    const priceMax = query.has("priceMax") ? Number(query.get("priceMax")) : undefined;
    const found = trips.filter(
        (trip) =>
            trip.status === "planned" &&
            cityKey(trip.origin.city) === cityKey(query.get("from") ?? "") &&
            cityKey(trip.destination.city) === cityKey(query.get("to") ?? "") &&
            localDay(trip.departureTime) === query.get("date") &&
            // A full trip is still listed, marked "Complet" (mock-up 02), whatever the number of seats asked for
            (trip.seatsLeft === 0 || trip.seatsLeft >= seatsMin) &&
            (priceMax === undefined || trip.price <= priceMax),
    );
    const byDeparture = (a, b) => a.departureTime.localeCompare(b.departureTime);
    found.sort(query.get("sort") === "price" ? (a, b) => a.price - b.price || byDeparture(a, b) : byDeparture);
    return { items: found.map(searchItem), pagination: { page: 1, total: found.length } };
}

/** @param {string} tripId */
export async function getTrip(tripId) {
    await wait();
    return copy(findTrip(tripId));
}

/** @param {string} token @param {any} body Body of `POST /trips` */
export async function publishTrip(token, { origin, destination, departureTime, price, seatsTotal, options = {} }) {
    await wait();
    const user = await userOf(token);
    if (user.role !== "conducteur") throw new ApiError("FORBIDDEN", "Drivers only", 403);
    // shortcut: lat and lon are not required here, as the form cannot send them yet (see trips.service.js)
    const place = (city) => PLACES[city.trim()] ?? { city: city.trim() };
    const trip = {
        id: newId("trip"),
        driverId: user.id,
        origin: place(origin.city),
        destination: place(destination.city),
        departureTime,
        price,
        seatsTotal,
        seatsLeft: seatsTotal,
        status: "planned",
        options: { pets: options.pets === true, smoking: options.smoking === true, luggage: "medium" },
        createdAt: new Date().toISOString(),
    };
    trips.push(trip);
    return copy(trip);
}

/** @param {string} token */
export async function getMyTrips(token) {
    await wait();
    const user = await userOf(token);
    if (user.role !== "conducteur") throw new ApiError("FORBIDDEN", "Drivers only", 403);
    const items = trips
        .filter((trip) => trip.driverId === user.id)
        .sort((a, b) => b.departureTime.localeCompare(a.departureTime))
        .map(({ id, origin, destination, departureTime, price, seatsTotal, seatsLeft, status }) => ({
            id,
            originCity: origin.city,
            destinationCity: destination.city,
            departureTime,
            price,
            seatsTotal,
            seatsLeft,
            status,
        }));
    return { items, pagination: { page: 1, total: items.length } };
}

/** @param {string} token @param {string} tripId @param {{ seats?: number }} body */
export async function bookTrip(token, tripId, { seats = 1 }) {
    await wait();
    const user = await userOf(token);
    const trip = findTrip(tripId);
    if (trip.driverId === user.id) throw new ApiError("FORBIDDEN", "A driver cannot book their own trip", 403);
    if (!Number.isInteger(seats) || seats < 1) throw new ApiError("VALIDATION_ERROR", "seats must be 1 or more", 400);
    const alreadyBooked = bookings.some((b) => b.tripId === tripId && b.userId === user.id && b.status !== "cancelled");
    if (alreadyBooked) throw new ApiError("ALREADY_BOOKED", "This trip is already booked by this person", 409);
    if (trip.seatsLeft < seats) throw new ApiError("NO_SEATS_LEFT", "Not enough seats left", 409);

    trip.seatsLeft -= seats;
    const booking = {
        id: newId("booking"),
        tripId,
        userId: user.id,
        seats,
        status: "confirmed",
        createdAt: new Date().toISOString(),
    };
    bookings.push(booking);
    return copy(booking);
}

/** @param {string} token @param {string} bookingId */
export async function cancelBooking(token, bookingId) {
    await wait();
    const user = await userOf(token);
    const booking = bookings.find(({ id }) => id === bookingId);
    if (!booking) throw new ApiError("BOOKING_NOT_FOUND", "No booking with this id", 404);
    if (booking.userId !== user.id) throw new ApiError("FORBIDDEN", "Not the owner of this booking", 403);
    if (booking.status === "cancelled") return;
    booking.status = "cancelled";
    findTrip(booking.tripId).seatsLeft += booking.seats;
}

/** @param {string} token */
export async function getMyBookings(token) {
    await wait();
    const user = await userOf(token);
    const items = bookings
        .filter((booking) => booking.userId === user.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ id, tripId, seats, status, createdAt }) => {
            const trip = trips.find((candidate) => candidate.id === tripId);
            return { id, tripId, seats, status, createdAt, trip: trip ? copy(trip) : null };
        });
    return { items, pagination: { page: 1, total: items.length } };
}

/** @param {string} token @param {string} tripId */
export async function getTripPassengers(token, tripId) {
    await wait();
    const user = await userOf(token);
    if (findTrip(tripId).driverId !== user.id) throw new ApiError("FORBIDDEN", "Only the driver of the trip", 403);
    const items = bookings
        .filter((booking) => booking.tripId === tripId && booking.status === "confirmed")
        .map(({ id, userId, seats, createdAt }) => ({
            bookingId: id,
            userId,
            ...people.get(userId),
            seats,
            createdAt,
        }));
    return { items };
}
