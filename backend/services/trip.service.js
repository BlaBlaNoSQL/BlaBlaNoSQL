import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { reviewModel } from "../models/review.model.js";
import { tripModel } from "../models/trip.model.js";
import { tripEventModel } from "../models/tripEvent.model.js";
import { userModel } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { cityKey, parisDay } from "../utils/tripKeys.js";
import { isUnknownOutcome, withCassandra } from "../utils/withCassandra.js";
import { writeThenPublish } from "../utils/writeThenPublish.js";
import { MAX_TRIP_TRIES } from "./booking.service.js";
import { average } from "./review.service.js";

/** Most results sent back by a search. */
export const SEARCH_LIMIT = 50;
// shortcut: no pagination (undecided, AGENTS.md §7), at most SCAN_LIMIT rows of one route and day are filtered;
// add the pagination chosen by the team, and MongoDB trips_search, when they land
const SCAN_LIMIT = 200;

const toPlace = ({ city, lat, lon }) => ({ city: city.trim(), lat, lon });
const tripNotFound = () => AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
/** Version after the one read; null (row older than the column) counts as 0 here, never in the condition. */
const nextVersion = ({ version }) => (version ?? 0) + 1;

/** @typedef {import("../models/trip.model.js").StoredTrip} StoredTrip */

/**
 * New total of seats: seats_left moves by the same difference, always computed from the row read in this try.
 * @throws {AppError} 409 when the seats already booked no longer fit
 */
function changeSeats({ seatsTotal, seatsLeft }, wanted = seatsTotal) {
    const left = seatsLeft + (wanted - seatsTotal);
    if (left < 0) throw AppError.conflict(`${seatsTotal - seatsLeft} seat(s) of this trip are already booked`);
    return { seatsTotal: wanted, seatsLeft: left };
}

/**
 * The trip once the changes of PUT /trips/:id are merged into the row read. Merging twice gives the same trip.
 * @param {StoredTrip} stored
 * @param {object} changes Already validated, only the fields sent
 * @returns {StoredTrip}
 * @throws {AppError} 400 when both cities become the same, 409 (see changeSeats)
 */
function applyChanges(stored, changes) {
    const { trip } = stored;
    const { origin, destination, departureTime, price, seatsTotal, status, options = {} } = changes;
    const originKey = origin ? cityKey(origin.city) : stored.originKey;
    const destinationKey = destination ? cityKey(destination.city) : stored.destinationKey;
    if ((origin || destination) && originKey === destinationKey) {
        throw AppError.validation("Invalid payload", [
            { field: "destination", message: "Must be another city than the origin" },
        ]);
    }
    return {
        trip: {
            ...trip,
            origin: origin ? toPlace(origin) : trip.origin,
            destination: destination ? toPlace(destination) : trip.destination,
            departureTime: departureTime ? new Date(departureTime).toISOString() : trip.departureTime,
            price: price ?? trip.price,
            ...changeSeats(trip, seatsTotal),
            status: status ?? trip.status,
            options: {
                pets: options.pets ?? trip.options.pets,
                smoking: options.smoking ?? trip.options.smoking,
                luggage: options.luggage ?? trip.options.luggage,
            },
        },
        originKey,
        destinationKey,
        version: nextVersion(stored),
    };
}

/** Payload of trip.updated (docs/bases/redis.md): the trip as the search shows it. */
const toEventPayload = ({ trip, version }, driver) => ({
    version,
    origin: trip.origin,
    destination: trip.destination,
    departureTime: trip.departureTime,
    price: trip.price,
    seatsTotal: trip.seatsTotal,
    seatsLeft: trip.seatsLeft,
    status: trip.status,
    driver: { id: trip.driverId, ...driver },
    options: trip.options,
});

/**
 * Publish, detail, change, deletion, list and search of trips (docs/api/api-rest.md, "Trajets" and "Recherche").
 * @param {{ trips?: typeof tripModel, users?: typeof userModel, reviews?: typeof reviewModel,
 *   events?: typeof tripEventModel, now?: () => Date }} [deps] Replaced in tests
 */
export function createTripService({
    trips = tripModel,
    users = userModel,
    reviews = reviewModel,
    events = tripEventModel,
    now = () => new Date(),
} = {}) {
    /**
     * One change of a trip by lightweight transaction (Q8), read again and tried again while the trip changes. A
     * timeout is settled by the SERIAL read that follows: `isDone` tells whether the row shows the change. If not, it is
     * sent again under the values just read, so that it can never apply on top of a late commit of the first send.
     * @param {string} tripId
     * @param {{ plan: (stored: StoredTrip) => Promise<StoredTrip | null>,
     *   send: (stored: StoredTrip, next: StoredTrip | null) => Promise<"applied" | "refused" | "gone">,
     *   isDone: (current: StoredTrip | null, before: StoredTrip) => boolean }} change plan: the trip after the change
     *   (null: deleted), may throw a 4xx; send: the transaction alone, any timeout it throws is an unknown outcome
     * @returns {Promise<{ reads: StoredTrip[], after: StoredTrip | null }>} reads: every state read before the change
     * @throws {AppError} 404 TRIP_NOT_FOUND, what `plan` throws, 503 after MAX_TRIP_TRIES
     */
    async function changeTrip(tripId, { plan, send, isDone }) {
        const reads = [];
        let doubt = false;
        try {
            let stored = await trips.findStored(tripId);
            if (!stored) throw tripNotFound();
            for (let attempt = 1; attempt <= MAX_TRIP_TRIES; attempt++) {
                const next = await plan(stored);
                reads.push(stored);
                const answer = await send(stored, next).catch((err) => {
                    if (!isUnknownOutcome(err)) throw err;
                    doubt = true;
                    return "unknown";
                });
                if (answer === "applied") return { reads, after: next };
                const current = answer === "gone" ? null : await trips.findStored(tripId);
                if (doubt && isDone(current, stored)) return { reads, after: current };
                if (!current) throw tripNotFound();
                stored = current;
            }
            throw AppError.serviceUnavailable("Trip too busy, try again");
        } catch (err) {
            if (doubt) {
                console.error(
                    `Trip ${tripId}: change in doubt, its copies and its event may be missing (${keysOf(reads)}):`,
                    err,
                );
            }
            throw err;
        }
    }

    /** Where the copies of a trip were, for the log of a failure. */
    const keysOf = (reads) =>
        reads.map((read) => `${read.originKey} > ${read.destinationKey}, ${read.trip.departureTime}`).join("; ");

    /**
     * The copies of trips_by_route_date and trips_by_driver. A failure is logged and does not fail the request: the trip
     * is written, Q7 is the reference and the copies only serve display (requetes.md, "Copies de Q8"). An error would
     * make the client retry a change already made: the old keys are lost for a PUT, and a DELETE would answer 404.
     */
    async function replaceCopies(tripId, reads, after) {
        try {
            await trips.replaceCopies(reads, after);
        } catch (err) {
            console.error(`Trip ${tripId}: copies not updated, to correct by hand (were at ${keysOf(reads)}):`, err);
        }
    }

    /**
     * First name and rating as a driver, as scripts/lib/mongoReindexer.js reads them for the same document.
     * @returns {Promise<{ name: string, rating: number | null, ratingCount: number } | null>} null without a first name
     */
    async function readDriver(driverId) {
        const name = (await users.findById(driverId))?.firstName;
        if (!name) return null;
        const { sum, count } = await reviews.findRating(driverId, "driver", { quorum: true });
        return { name, rating: average(sum, count), ratingCount: count };
    }

    /** Publishes once the write is done: writeThenPublish bounds the publication and only logs a Redis failure. */
    const publishEvent = (type, tripId, payload) =>
        writeThenPublish(
            type,
            async () => payload,
            () => ({ type, id: tripId, occurredAt: now(), payload }),
            { events },
        );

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
            if (!trip) throw tripNotFound();
            return trip;
        },

        /**
         * PUT /trips/:id (Q8), then trip.updated. The caller has checked that the user owns the trip.
         * @param {string} tripId Already validated UUID, any case
         * @param {object} changes Already validated (validateUpdateTrip): only the fields sent
         * @returns {Promise<StoredTrip["trip"]>} The trip after the change, as getById returns it
         * @throws {AppError} 400 when both cities become the same, 404 TRIP_NOT_FOUND, 409 when fewer seats than already
         *   booked, 503 when Cassandra is down or the trip too busy
         */
        async update(tripId, changes) {
            const id = tripId.toLowerCase();
            return withCassandra(async () => {
                let driver;
                const { reads, after } = await changeTrip(id, {
                    async plan(stored) {
                        const next = applyChanges(stored, changes);
                        // Read before the write, for the event: a failure here is a 503 with nothing written
                        if (driver === undefined) driver = await readDriver(stored.trip.driverId);
                        return next;
                    },
                    async send(stored, next) {
                        const fields = Object.keys(changes).filter(
                            (field) => field !== "seatsTotal" || next.trip.seatsTotal !== stored.trip.seatsTotal,
                        );
                        return trips.update(stored, next, fields);
                    },
                    // The version moved and the trip has every value asked for: nothing left to write
                    isDone: (current, before) =>
                        current !== null &&
                        current.version !== before.version &&
                        isDeepStrictEqual(applyChanges(current, changes).trip, current.trip),
                });
                await replaceCopies(id, reads, after);
                if (driver) await publishEvent("trip.updated", id, toEventPayload(after, driver));
                else console.error(`Trip ${id}: trip.updated not published, its driver has no first name in users`);
                return after.trip;
            });
        },

        /**
         * DELETE /trips/:id (Q8), then trip.deleted with the version read plus 1. The caller has checked the rights. The
         * bookings of the trip stay, for the history (docs/bases/cassandra.md, "Q8, supprimer").
         * @param {string} tripId Already validated UUID, any case
         * @throws {AppError} 404 TRIP_NOT_FOUND, 503 when Cassandra is down or the trip too busy
         */
        async remove(tripId) {
            const id = tripId.toLowerCase();
            await withCassandra(async () => {
                const { reads } = await changeTrip(id, {
                    plan: async () => null,
                    send: async (stored) => trips.remove(stored),
                    isDone: (current) => current === null,
                });
                await replaceCopies(id, reads, null);
                await publishEvent("trip.deleted", id, { version: nextVersion(reads.at(-1)) });
            });
        },

        /**
         * GET /users/me/trips (Q9), latest departure first.
         * @param {{ driverId: string, limit?: number, cursor?: string }} request Already validated
         */
        async listByDriver({ driverId, limit = 20, cursor }) {
            const { items, nextCursor } = await withCassandra(() => trips.findByDriver(driverId, { limit, cursor }));
            return { items, pagination: { limit, nextCursor } };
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
