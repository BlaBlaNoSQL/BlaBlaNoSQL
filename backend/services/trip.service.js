import { randomUUID } from "node:crypto";
import { tripModel } from "../models/trip.model.js";
import { AppError } from "../utils/AppError.js";
import { cityKey, parisDay } from "../utils/tripKeys.js";
import { withCassandra } from "../utils/withCassandra.js";

/** Most results sent back by a search. */
export const SEARCH_LIMIT = 50;
// shortcut: no pagination (undecided, AGENTS.md §7), at most SCAN_LIMIT rows of one route and day are filtered;
// add the pagination chosen by the team, and MongoDB trips_search, when they land
const SCAN_LIMIT = 200;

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
                day: parisDay(new Date(trip.departureTime)),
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
         * Q10 fallback search: route and Paris day, then departed trips, price and seats filtered out here, then
         * each result completed from trips (Q7). Results carry `driver: { id }` only (no name nor rating yet).
         * @param {{ from: string, to: string, date: string, priceMax?: number, seatsMin?: number,
         *   sort: "departureTime" | "price" }} query Already validated
         */
        async search({ from, to, date, priceMax, seatsMin, sort }) {
            const keys = { originKey: cityKey(from), destinationKey: cityKey(to), day: date };
            const rows = await withCassandra(() => trips.findByRouteAndDay(keys, SCAN_LIMIT));
            const departedBefore = now().getTime();
            const items = rows.filter(
                (trip) =>
                    // a search on today's date must not offer trips that have already left
                    Date.parse(trip.departureTime) > departedBefore &&
                    (priceMax === undefined || trip.price <= priceMax) &&
                    (seatsMin === undefined || trip.seatsLeft >= seatsMin),
            );
            // rows come by departure time; the sort is stable, so equal prices keep that order
            if (sort === "price") items.sort((a, b) => a.price - b.price);
            // trips_by_route_date has no seatsTotal, status nor options, which the contract (and the front) require:
            // read each result in trips (Q7), SEARCH_LIMIT reads at most. Only trips still open to booking are kept.
            const found = items.slice(0, SEARCH_LIMIT);
            const details = await withCassandra(() => Promise.all(found.map((item) => trips.findById(item.id))));
            return details
                .filter((trip) => trip?.status === "planned")
                .map((trip) => ({
                    id: trip.id,
                    origin: trip.origin,
                    destination: trip.destination,
                    departureTime: trip.departureTime,
                    price: trip.price,
                    seatsTotal: trip.seatsTotal,
                    seatsLeft: trip.seatsLeft,
                    status: trip.status,
                    driver: { id: trip.driverId },
                    options: trip.options,
                }));
        },
    };
}

export const tripService = createTripService();
