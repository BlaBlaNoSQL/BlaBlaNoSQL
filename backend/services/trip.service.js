import { randomUUID } from "node:crypto";
import { tripModel } from "../models/trip.model.js";
import { AppError } from "../utils/AppError.js";
import { withCassandra } from "../utils/withCassandra.js";

/** Most results sent back by a search. */
export const SEARCH_LIMIT = 50;
// shortcut: no pagination (undecided, AGENTS.md §7), at most SCAN_LIMIT rows of one route and day are filtered;
// add the pagination chosen by the team, and MongoDB trips_search, when they land
const SCAN_LIMIT = 200;

const parisDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" });

/**
 * Partition key of a city (docs/bases/cassandra.md, "Villes normalisées dans la clé"): trimmed, lower case, no
 * accents, every run of other characters than letters and digits replaced by a dash. Same function to publish and
 * to search, or both would land on different partitions.
 * @param {string} city
 */
export const cityKey = (city) =>
    city
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .replace(/[^\p{L}\p{N}]+/gu, "-");

/**
 * Day of a departure in Paris time, the one people search for (a departure at 0:30 in Paris on the 18th is the 17th
 * in UTC).
 * @param {Date} date
 * @returns {string} YYYY-MM-DD
 */
export const toParisDay = (date) => parisDay.format(date);

const toPlace = ({ city, lat, lon }) => ({ city: city.trim(), lat, lon });

/**
 * Publish, detail and search of trips (docs/api/api-rest.md, "Trajets" and "Recherche").
 * @param {{ trips?: typeof tripModel, now?: () => Date }} [deps] Replaced in tests
 */
export function createTripService({ trips = tripModel, now = () => new Date() } = {}) {
    return {
        /**
         * @param {string} driverId `sub` of the token
         * @param {{ origin: object, destination: object, departureTime: string, price: number, seatsTotal: number,
         *   options?: { pets?: boolean, smoking?: boolean, luggage?: string } }} input Already validated
         */
        async publish(driverId, { origin, destination, departureTime, price, seatsTotal, options = {} }) {
            const trip = {
                id: randomUUID(),
                driverId,
                origin: toPlace(origin),
                destination: toPlace(destination),
                departureTime: new Date(departureTime).toISOString(),
                price,
                seatsTotal,
                seatsLeft: seatsTotal,
                status: "planned",
                options: { pets: options.pets ?? null, smoking: options.smoking ?? null, luggage: options.luggage ?? null },
                createdAt: now().toISOString(),
            };
            const keys = {
                originKey: cityKey(trip.origin.city),
                destinationKey: cityKey(trip.destination.city),
                day: toParisDay(new Date(trip.departureTime)),
            };
            await withCassandra(() => trips.insert(trip, keys));
            return trip;
        },

        /**
         * @param {string} tripId Already validated UUID
         * @throws {AppError} 404 TRIP_NOT_FOUND
         */
        async getById(tripId) {
            const trip = await withCassandra(() => trips.findById(tripId));
            if (!trip) throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
            return trip;
        },

        /**
         * Q10 fallback search: route and Paris day, then price and seats filters here.
         * @param {{ from: string, to: string, date: string, priceMax?: number, seatsMin?: number,
         *   sort: "departureTime" | "price" }} query Already validated
         */
        async search({ from, to, date, priceMax, seatsMin, sort }) {
            const keys = { originKey: cityKey(from), destinationKey: cityKey(to), day: date };
            const rows = await withCassandra(() => trips.findByRouteAndDay(keys, SCAN_LIMIT));
            const items = rows.filter(
                (trip) =>
                    (priceMax === undefined || trip.price <= priceMax) &&
                    (seatsMin === undefined || trip.seatsLeft >= seatsMin),
            );
            // rows come by departure time; the sort is stable, so equal prices keep that order
            if (sort === "price") items.sort((a, b) => a.price - b.price);
            return items.slice(0, SEARCH_LIMIT);
        },
    };
}

export const tripService = createTripService();
