import { ApiError } from "./apiClient.js";
import { getMe as getMockUser } from "./auth.mock.js";

/**
 * FAKE trip and booking service, used instead of the API when VITE_USE_MOCK_TRIPS=true (see trips.service.js).
 * It answers with the bodies and the errors of the contract (docs/api/api-rest.md), which trips.service.js then reads
 * as it reads the API's. Everything lives in memory only: a page reload brings the demo trips back and forgets what
 * was published or booked. Never meant for production.
 * It also holds the demo data of the reviews and the positions, answered by reviews.mock.js and positions.mock.js.
 */

const DELAY_MS = 400;

export const wait = () => new Promise((resolve) => setTimeout(resolve, DELAY_MS));

/** Names of the people known here, by id. Camille and Thomas are also mock accounts (auth.mock.js), same ids. */
export const people = new Map([
    ["mock-1", { firstName: "Camille", lastName: "Martin" }],
    ["mock-driver-1", { firstName: "Thomas", lastName: "Renard" }],
    ["mock-driver-2", { firstName: "Sarah", lastName: "Lemoine" }],
    ["mock-driver-3", { firstName: "Karim", lastName: "Benali" }],
    ["mock-driver-4", { firstName: "Julie", lastName: "Morel" }],
    ["mock-driver-5", { firstName: "Marc", lastName: "Girard" }],
    ["mock-driver-6", { firstName: "Inès", lastName: "Fontaine" }],
    ["mock-driver-7", { firstName: "Hugo", lastName: "Lambert" }],
    ["mock-driver-8", { firstName: "Chloé", lastName: "Roux" }],
    ["mock-p-1", { firstName: "Léa", lastName: "Dubois" }],
    ["mock-p-2", { firstName: "Adrien", lastName: "Martin" }],
    ["mock-p-3", { firstName: "Nora", lastName: "Petit" }],
    ["mock-p-4", { firstName: "Yanis", lastName: "Moreau" }],
    ["mock-p-5", { firstName: "Emma", lastName: "Leroy" }],
    ["mock-p-6", { firstName: "Lucas", lastName: "Fournier" }],
    ["mock-p-7", { firstName: "Manon", lastName: "Bonnet" }],
    ["mock-p-8", { firstName: "Théo", lastName: "Mercier" }],
]);

/** Coordinates of the demo cities (WGS 84), as the contract sends them with each city. */
export const PLACES = {
    Limoges: { city: "Limoges", lat: 45.8336, lon: 1.2611 },
    Bordeaux: { city: "Bordeaux", lat: 44.8378, lon: -0.5792 },
    "Clermont-Ferrand": { city: "Clermont-Ferrand", lat: 45.7772, lon: 3.087 },
    Paris: { city: "Paris", lat: 48.8566, lon: 2.3522 },
    Poitiers: { city: "Poitiers", lat: 46.5802, lon: 0.3404 },
    Lyon: { city: "Lyon", lat: 45.764, lon: 4.8357 },
    Toulouse: { city: "Toulouse", lat: 43.6047, lon: 1.4442 },
    Nantes: { city: "Nantes", lat: 47.2184, lon: -1.5536 },
    Tours: { city: "Tours", lat: 47.3941, lon: 0.6848 },
    Marseille: { city: "Marseille", lat: 43.2965, lon: 5.3698 },
    "La Rochelle": { city: "La Rochelle", lat: 46.1603, lon: -1.1511 },
    "Brive-la-Gaillarde": { city: "Brive-la-Gaillarde", lat: 45.1589, lon: 1.5331 },
    Angoulême: { city: "Angoulême", lat: 45.6484, lon: 0.1562 },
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

/**
 * @param {number} minutes
 * @returns {string} ISO 8601 of that many minutes ago
 */
function departureMinutesAgo(minutes) {
    return new Date(Date.now() - minutes * 60_000).toISOString();
}

let nextId = 1;
export const newId = (prefix) => `mock-${prefix}-${nextId++}`;

/** A trip stored as `GET /trips/:id` gives it. */
function demoTrip(driverId, origin, destination, days, time, price, seatsTotal, seatsLeft, options = {}) {
    return {
        id: newId("trip"),
        driverId,
        origin: PLACES[origin],
        destination: PLACES[destination],
        departureTime: options.departureTime ?? departureIn(days, time),
        price,
        seatsTotal,
        seatsLeft,
        status: options.status ?? "planned",
        options: { pets: options.pets ?? false, smoking: options.smoking ?? false, luggage: "medium" },
        createdAt: new Date().toISOString(),
    };
}

/**
 * Trips of the demo accounts, written by hand so that each screen has something to show:
 * - Thomas (mock-driver-1) drives trips to come, one under way, and trips that are over, some still to rate;
 * - Camille (mock-1) has booked some of them, and trips of other drivers (one booking cancelled).
 */
export const trips = [
    demoTrip("mock-driver-1", "Limoges", "Bordeaux", 1, "07:10", 18, 4, 2),
    demoTrip("mock-driver-2", "Limoges", "Bordeaux", 1, "08:30", 20, 3, 1, { pets: true }),
    demoTrip("mock-driver-3", "Limoges", "Bordeaux", 1, "13:00", 17, 3, 3),
    demoTrip("mock-driver-4", "Limoges", "Bordeaux", 1, "18:15", 19, 3, 0),
    demoTrip("mock-driver-1", "Limoges", "Clermont-Ferrand", 3, "09:00", 22, 3, 1),
    demoTrip("mock-driver-1", "Limoges", "Paris", 10, "08:00", 35, 4, 4),
    demoTrip("mock-driver-2", "Bordeaux", "Limoges", 2, "17:45", 18, 3, 1, { smoking: true }),
    demoTrip("mock-driver-3", "Limoges", "Poitiers", 2, "17:45", 12, 4, 3),
    demoTrip("mock-driver-4", "Paris", "Lyon", 1, "07:30", 32, 3, 2),
];
const [thomasTomorrow, , , , thomasClermont, , sarahBackHome, karimPoitiers] = trips;

/** Trips to come, besides the first ones. */
const thomasToulouse = demoTrip("mock-driver-1", "Limoges", "Toulouse", 5, "07:30", 28, 4, 1);
const thomasBack = demoTrip("mock-driver-1", "Bordeaux", "Limoges", 7, "18:00", 18, 3, 2, { pets: true });
const julieLyon = demoTrip("mock-driver-4", "Paris", "Lyon", 5, "08:15", 31, 3, 1);
const chloeRochelle = demoTrip("mock-driver-8", "Limoges", "La Rochelle", 12, "10:00", 24, 4, 2);

/**
 * Trips of v0.4: under way (to follow live, positions.mock.js; it must stay the only one) and over (to rate and to
 * replay). Camille and Thomas took part in them, so that both sides can be tried with the demo accounts.
 */
const underway = demoTrip("mock-driver-1", "Limoges", "Bordeaux", 0, "", 18, 4, 2, {
    departureTime: departureMinutesAgo(55),
    status: "in_progress",
});
/** @param {Parameters<typeof demoTrip>} args A trip that is over */
const done = (...args) => demoTrip(...args.slice(0, 8), { ...args[8], status: "done" });
// Thomas drove them
const thomasBrive = done("mock-driver-1", "Limoges", "Brive-la-Gaillarde", -3, "09:00", 9, 3, 1);
const doneWithThomas = done("mock-driver-1", "Limoges", "Bordeaux", -18, "08:30", 18, 4, 2);
const thomasBordeaux = done("mock-driver-1", "Limoges", "Bordeaux", -25, "07:45", 18, 4, 2);
const olderWithThomas = done("mock-driver-1", "Limoges", "Poitiers", -40, "17:45", 12, 4, 2);
const thomasParis = done("mock-driver-1", "Limoges", "Paris", -60, "06:30", 35, 4, 2);
// Camille went with other drivers
const karimClermont = done("mock-driver-3", "Limoges", "Clermont-Ferrand", -5, "08:00", 21, 3, 1);
const doneWithSarah = done("mock-driver-2", "Bordeaux", "Limoges", -10, "18:00", 18, 3, 2);
const julieParisLyon = done("mock-driver-4", "Paris", "Lyon", -22, "09:15", 30, 3, 1);
const reviewedWithSarah = done("mock-driver-2", "Limoges", "Bordeaux", -30, "08:30", 20, 3, 2);
const marcToulouse = done("mock-driver-5", "Limoges", "Toulouse", -50, "07:00", 27, 4, 2);
const inesNantes = done("mock-driver-6", "Bordeaux", "Nantes", -65, "10:30", 29, 3, 2);
// Other drivers, so that each one has reviews (but Chloé, new: "Pas encore d'avis")
const sarahOld = done("mock-driver-2", "Bordeaux", "Limoges", -45, "17:30", 18, 3, 1);
const sarahOlder = done("mock-driver-2", "Limoges", "Bordeaux", -70, "08:00", 19, 3, 2);
const karimPoitiersOld = done("mock-driver-3", "Limoges", "Poitiers", -12, "17:45", 12, 4, 2);
const karimTours = done("mock-driver-3", "Poitiers", "Tours", -33, "12:00", 9, 3, 2);
const julieLyonParis = done("mock-driver-4", "Lyon", "Paris", -48, "16:00", 32, 4, 1);
const marcBordeaux = done("mock-driver-5", "Toulouse", "Bordeaux", -15, "14:30", 22, 3, 2);
const inesBack = done("mock-driver-6", "Nantes", "Bordeaux", -27, "09:00", 29, 3, 1);
const hugoMarseille = done("mock-driver-7", "Lyon", "Marseille", -9, "07:30", 27, 4, 2);

trips.push(
    thomasToulouse,
    thomasBack,
    julieLyon,
    chloeRochelle,
    underway,
    thomasBrive,
    doneWithThomas,
    thomasBordeaux,
    olderWithThomas,
    thomasParis,
    karimClermont,
    doneWithSarah,
    julieParisLyon,
    reviewedWithSarah,
    marcToulouse,
    inesNantes,
    sarahOld,
    sarahOlder,
    karimPoitiersOld,
    karimTours,
    julieLyonParis,
    marcBordeaux,
    inesBack,
    hugoMarseille,
);

/**
 * Bookings stored as `POST /trips/:id/bookings` gives them: `[trip, passenger, seats, status]`, status "confirmed"
 * unless given. The seats left of each trip above count them (and, on other drivers' trips, passengers not listed).
 */
export const bookings = [
    // Thomas's passengers
    [thomasTomorrow, "mock-p-1", 1],
    [thomasTomorrow, "mock-p-2", 1],
    [thomasClermont, "mock-p-3", 2],
    [thomasToulouse, "mock-p-6", 1],
    [thomasToulouse, "mock-p-8", 2],
    [thomasBack, "mock-p-1", 1],
    [underway, "mock-1", 1],
    [underway, "mock-p-2", 1],
    [thomasBrive, "mock-p-4", 1],
    [thomasBrive, "mock-p-5", 1],
    [doneWithThomas, "mock-1", 1],
    [doneWithThomas, "mock-p-1", 1],
    [thomasBordeaux, "mock-p-6", 1],
    [thomasBordeaux, "mock-p-7", 1],
    [olderWithThomas, "mock-p-2", 1],
    [olderWithThomas, "mock-p-3", 1],
    [thomasParis, "mock-p-2", 1],
    [thomasParis, "mock-p-8", 1],
    // Camille's other bookings: to come, cancelled, over
    [sarahBackHome, "mock-1", 1],
    [julieLyon, "mock-1", 1],
    [chloeRochelle, "mock-1", 2],
    [karimPoitiers, "mock-1", 1, "cancelled"],
    [karimClermont, "mock-1", 1],
    [karimClermont, "mock-p-4", 1],
    [doneWithSarah, "mock-1", 1],
    [julieParisLyon, "mock-1", 1],
    [julieParisLyon, "mock-p-5", 1],
    [reviewedWithSarah, "mock-1", 1],
    [marcToulouse, "mock-1", 1],
    [marcToulouse, "mock-p-3", 1],
    [inesNantes, "mock-1", 1],
    // Passengers of the other drivers, who reviewed them
    [sarahOld, "mock-p-4", 1],
    [sarahOld, "mock-p-5", 1],
    [sarahOlder, "mock-p-6", 1],
    [karimPoitiersOld, "mock-p-1", 1],
    [karimPoitiersOld, "mock-p-7", 1],
    [karimTours, "mock-p-8", 1],
    [julieLyonParis, "mock-p-2", 1],
    [julieLyonParis, "mock-p-4", 1],
    [julieLyonParis, "mock-p-6", 1],
    [marcBordeaux, "mock-p-7", 1],
    [inesBack, "mock-p-1", 1],
    [inesBack, "mock-p-8", 1],
    [hugoMarseille, "mock-p-2", 1],
    [hugoMarseille, "mock-p-5", 1],
].map(([trip, userId, seats, status = "confirmed"]) => ({
    id: newId("booking"),
    tripId: trip.id,
    userId,
    seats,
    status,
    // Booked a week before the departure, or today for a trip leaving sooner
    createdAt: new Date(Math.min(Date.now(), Date.parse(trip.departureTime) - 7 * 86_400_000)).toISOString(),
}));

/**
 * Reviews stored as `POST /trips/:id/reviews` gives them. Still to rate: for Camille, her drivers of 5, 10 and 18 days
 * ago; for Thomas, his passengers of 3 and 18 days ago.
 */
export const reviews = [
    // Of Thomas, and by him
    [thomasBrive, "mock-p-4", "mock-driver-1", "passager", 5, "Très agréable, je recommande."],
    [doneWithThomas, "mock-p-1", "mock-driver-1", "passager", 5, "Conduite très sûre, merci !"],
    [thomasBordeaux, "mock-p-6", "mock-driver-1", "passager", 5, "Ponctuel et de bonne humeur."],
    [thomasBordeaux, "mock-p-7", "mock-driver-1", "passager", 4, null],
    [thomasBordeaux, "mock-driver-1", "mock-p-6", "conducteur", 5, null],
    [thomasBordeaux, "mock-driver-1", "mock-p-7", "conducteur", 4, "Un peu en retard au rendez-vous."],
    [olderWithThomas, "mock-p-2", "mock-driver-1", "passager", 5, null],
    [olderWithThomas, "mock-p-3", "mock-driver-1", "passager", 4, "Bon trajet, un peu de retard au départ."],
    [olderWithThomas, "mock-driver-1", "mock-p-2", "conducteur", 5, null],
    [thomasParis, "mock-p-2", "mock-driver-1", "passager", 5, "Voiture propre, trajet rapide."],
    [thomasParis, "mock-p-8", "mock-driver-1", "passager", 4, null],
    [thomasParis, "mock-driver-1", "mock-p-2", "conducteur", 5, "Toujours un plaisir."],
    [thomasParis, "mock-driver-1", "mock-p-8", "conducteur", 5, null],
    // Of Camille, and by her
    [julieParisLyon, "mock-1", "mock-driver-4", "passager", 5, "Trajet parfait, très bonne ambiance."],
    [julieParisLyon, "mock-driver-4", "mock-1", "conducteur", 5, "Passagère très sympathique."],
    [reviewedWithSarah, "mock-driver-2", "mock-1", "conducteur", 5, "Passagère ponctuelle et agréable."],
    [reviewedWithSarah, "mock-1", "mock-driver-2", "passager", 4, null],
    [marcToulouse, "mock-1", "mock-driver-5", "passager", 4, "Bien, mais beaucoup d'arrêts."],
    [marcToulouse, "mock-driver-5", "mock-1", "conducteur", 4, null],
    [inesNantes, "mock-1", "mock-driver-6", "passager", 5, null],
    [inesNantes, "mock-driver-6", "mock-1", "conducteur", 5, "Je reprendrai Camille avec plaisir."],
    // Of the other drivers
    [sarahOld, "mock-p-4", "mock-driver-2", "passager", 5, "Super conductrice."],
    [sarahOld, "mock-p-5", "mock-driver-2", "passager", 5, null],
    [sarahOlder, "mock-p-6", "mock-driver-2", "passager", 4, null],
    [karimPoitiersOld, "mock-p-1", "mock-driver-3", "passager", 4, null],
    [karimPoitiersOld, "mock-p-7", "mock-driver-3", "passager", 3, "Musique un peu forte."],
    [karimTours, "mock-p-8", "mock-driver-3", "passager", 4, null],
    [julieLyonParis, "mock-p-2", "mock-driver-4", "passager", 5, null],
    [julieLyonParis, "mock-p-4", "mock-driver-4", "passager", 5, "Très ponctuelle."],
    [julieLyonParis, "mock-p-6", "mock-driver-4", "passager", 4, null],
    [marcBordeaux, "mock-p-7", "mock-driver-5", "passager", 5, null],
    [inesBack, "mock-p-1", "mock-driver-6", "passager", 5, "Conduite douce, je recommande."],
    [inesBack, "mock-p-8", "mock-driver-6", "passager", 4, null],
    [hugoMarseille, "mock-p-2", "mock-driver-7", "passager", 3, "Départ avec 20 minutes de retard."],
    [hugoMarseille, "mock-p-5", "mock-driver-7", "passager", 4, null],
].map(([trip, authorId, targetUserId, authorRole, rating, comment]) => ({
    id: newId("review"),
    tripId: trip.id,
    authorId,
    targetUserId,
    authorRole,
    rating,
    comment,
    createdAt: new Date(Date.parse(trip.departureTime) + 86_400_000).toISOString(),
}));

/**
 * Other drivers' trips of the next two weeks on usual routes, so that most searches find something: `[from, to,
 * price, departures a day at most]`, both ways. Drawn from a fixed seed: the same trips at each start.
 */
const USUAL_ROUTES = [
    ["Limoges", "Bordeaux", 18, 4],
    ["Paris", "Lyon", 31, 4],
    ["Limoges", "Paris", 34, 3],
    ["Limoges", "Poitiers", 12, 2],
    ["Limoges", "Clermont-Ferrand", 21, 2],
    ["Limoges", "Toulouse", 27, 2],
    ["Limoges", "Brive-la-Gaillarde", 9, 2],
    ["Bordeaux", "Toulouse", 22, 3],
    ["Bordeaux", "Nantes", 29, 2],
    ["Bordeaux", "La Rochelle", 17, 2],
    ["Angoulême", "Bordeaux", 13, 2],
    ["Lyon", "Marseille", 27, 3],
    ["Poitiers", "Tours", 9, 2],
];
const TIMES = [
    "06:30",
    "07:15",
    "08:00",
    "09:30",
    "11:00",
    "12:45",
    "14:00",
    "15:30",
    "17:00",
    "17:45",
    "18:30",
    "20:00",
];
const OTHER_DRIVERS = [2, 3, 4, 5, 6, 7, 8].map((n) => `mock-driver-${n}`);

/** Small seeded generator (mulberry32), so that the demo data stays the same from one start to the next. */
function seeded(seed) {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const random = seeded(2026);
const pick = (list) => list[Math.floor(random() * list.length)];

for (let day = 0; day <= 14; day += 1) {
    for (const [from, to, price, perDay] of USUAL_ROUTES) {
        for (const [origin, destination] of [
            [from, to],
            [to, from],
        ]) {
            const count = Math.floor(random() * (perDay + 1));
            const times = [...TIMES].sort(() => random() - 0.5).slice(0, count);
            for (const time of times) {
                // Today, only what has not left yet
                if (day === 0 && Date.parse(departureIn(0, time)) < Date.now() + 3_600_000) continue;
                const seatsTotal = random() < 0.5 ? 3 : 4;
                const seatsLeft = random() < 0.12 ? 0 : 1 + Math.floor(random() * seatsTotal);
                const tripPrice = price + Math.round(random() * 6) - 3;
                trips.push(
                    demoTrip(pick(OTHER_DRIVERS), origin, destination, day, time, tripPrice, seatsTotal, seatsLeft, {
                        pets: random() < 0.3,
                        smoking: random() < 0.1,
                    }),
                );
            }
        }
    }
}

/**
 * @param {string} userId
 * @returns {{ average: number | null, count: number }} As `GET /users/:id/rating` gives it
 */
export function ratingOf(userId) {
    const received = reviews.filter((review) => review.targetUserId === userId);
    const total = received.reduce((sum, review) => sum + review.rating, 0);
    return {
        average: received.length > 0 ? Math.round((total / received.length) * 10) / 10 : null,
        count: received.length,
    };
}

/**
 * @param {string} userId
 * @param {{ driverId: string, id: string }} trip
 * @returns {boolean} The person drives the trip, or has a confirmed booking on it
 */
export function isParticipant(userId, trip) {
    return (
        trip.driverId === userId ||
        bookings.some(
            (booking) => booking.tripId === trip.id && booking.userId === userId && booking.status === "confirmed",
        )
    );
}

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
export async function userOf(token) {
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
export function findTrip(tripId) {
    const trip = trips.find(({ id }) => id === tripId);
    if (!trip) throw new ApiError("TRIP_NOT_FOUND", "No trip with this id", 404);
    return trip;
}

/** @returns {object} A copy, so that the screens never change what is stored here */
export const copy = (value) => structuredClone(value);

/** A result of `GET /trips/search`: the detail without `driverId` and `createdAt`, with the driver. */
function searchItem(trip) {
    const { driverId, ...item } = copy(trip);
    delete item.createdAt;
    const { average, count } = ratingOf(driverId);
    return { ...item, driver: { id: driverId, name: nameOf(driverId), rating: average, ratingCount: count } };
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
    // shortcut: lat and lon are not required here, the site does not look the cities up with the mocks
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

/** @param {string} token @param {string} tripId @param {any} body Body of `PUT /trips/:id`: the fields to change */
export async function updateTrip(token, tripId, { seatsTotal, options, ...fields }) {
    await wait();
    const user = await userOf(token);
    const trip = findTrip(tripId);
    if (trip.driverId !== user.id) throw new ApiError("FORBIDDEN", "Only the driver of the trip", 403);
    if (fields.departureTime !== undefined && Date.parse(fields.departureTime) <= Date.now()) {
        throw new ApiError("VALIDATION_ERROR", "departureTime must be in the future", 400);
    }
    const booked = trip.seatsTotal - trip.seatsLeft;
    if (seatsTotal < booked) throw new ApiError("CONFLICT", "Fewer seats than already booked", 409);

    Object.assign(trip, fields);
    Object.assign(trip.options, options);
    if (seatsTotal !== undefined) Object.assign(trip, { seatsTotal, seatsLeft: seatsTotal - booked });
    return copy(trip);
}

/** @param {string} token @param {string} tripId */
export async function deleteTrip(token, tripId) {
    await wait();
    const user = await userOf(token);
    const trip = findTrip(tripId);
    if (trip.driverId !== user.id && user.role !== "admin") {
        throw new ApiError("FORBIDDEN", "Only the driver of the trip", 403);
    }
    trips.splice(trips.indexOf(trip), 1);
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
