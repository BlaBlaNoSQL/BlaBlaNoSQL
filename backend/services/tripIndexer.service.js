import { setTimeout as delay } from "node:timers/promises";
import { checkEvent } from "../models/tripEvent.model.js";
import { isRefusedByValidation, tripSearchModel } from "../models/tripSearch.model.js";
import { isUuid } from "../utils/isUuid.js";

/** An entry that can never be applied (not JSON, outside the contract, refused by the validation). */
class InvalidEventError extends Error {}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * isUuid accepts capitals, MongoDB compares _id exactly: one spelling for every id, the lowercase one Cassandra writes,
 * so that the same trip in capitals never makes a second copy.
 */
const toId = (value) => (typeof value === "string" ? value.toLowerCase() : value);

function invalid(condition, message) {
    if (condition) throw new InvalidEventError(message);
}

/**
 * Reads one stream entry: JSON of the contract (docs/bases/redis.md), checked by the same function as the publication.
 * @param {{ id: string, data: string | null }} entry
 * @returns {{ type: string, id: string, occurredAt: Date, payload: object }}
 * @throws {InvalidEventError}
 */
function parseEntry({ data }) {
    invalid(data === null, "entry trimmed from the stream before it was read");
    let event;
    try {
        event = JSON.parse(data);
    } catch {
        throw new InvalidEventError("data is not JSON");
    }
    try {
        const checked = checkEvent(isObject(event) ? event : undefined);
        return { ...checked, id: toId(checked.id), occurredAt: new Date(checked.occurredAt) };
    } catch (err) {
        throw new InvalidEventError(err.message);
    }
}

function checkVersion(version) {
    invalid(!(Number.isInteger(version) && version >= 1), "version must be an integer ≥ 1");
    return version;
}

/** { city, lat, lon } of the API contract, to the GeoJSON point of the copy ([longitude, latitude]). */
function toPlace(place, name) {
    invalid(!isObject(place), `${name} must be an object`);
    return { city: place.city, location: { type: "Point", coordinates: [place.lon, place.lat] } };
}

/**
 * Options given, as toSearchDocument of the reindex script copies them: the validation accepts a missing option, not
 * null (an option the trip was published without). Undefined when none is given: `options` is then left out.
 */
function toOptions(options) {
    if (options === undefined || options === null) return undefined;
    invalid(!isObject(options), "options must be an object");
    const fields = ["pets", "smoking", "luggage"].filter((field) => options[field] !== undefined && options[field] !== null);
    return fields.length === 0 ? undefined : Object.fromEntries(fields.map((field) => [field, options[field]]));
}

/**
 * Document of trips_search from a trip.created or trip.updated payload, built field by field: nothing else of the
 * payload is copied. Types and bounds are checked by the validation of the collection (docs/bases/mongodb.md).
 */
function toSearchDocument(tripId, payload, updatedAt) {
    const { driver } = payload;
    invalid(!isObject(driver), "driver must be an object");
    const departureTime = new Date(payload.departureTime);
    const options = toOptions(payload.options);
    invalid(typeof payload.departureTime !== "string" || Number.isNaN(departureTime.getTime()), "invalid departureTime");
    return {
        _id: tripId,
        version: checkVersion(payload.version),
        origin: toPlace(payload.origin, "origin"),
        destination: toPlace(payload.destination, "destination"),
        departureTime,
        price: payload.price,
        seatsTotal: payload.seatsTotal,
        seatsLeft: payload.seatsLeft,
        status: payload.status,
        driver: { id: toId(driver.id), name: driver.name, rating: driver.rating ?? null, ratingCount: driver.ratingCount ?? 0 },
        ...(options === undefined ? {} : { options }),
        updatedAt,
    };
}

/** Booking events: the trip they change, checked before it goes into a filter. */
function toSeatsChange({ payload, occurredAt }) {
    invalid(!isUuid(payload.tripId), "tripId must be a uuid");
    invalid(!(Number.isInteger(payload.seatsLeft) && payload.seatsLeft >= 0), "seatsLeft must be an integer ≥ 0");
    return [
        toId(payload.tripId),
        { seatsLeft: payload.seatsLeft, version: checkVersion(payload.version), updatedAt: occurredAt },
    ];
}

function toRatingChange({ payload }) {
    const { targetUserId, rating, ratingCount } = payload;
    invalid(!isUuid(targetUserId), "targetUserId must be a uuid");
    invalid(!(typeof rating === "number" && rating >= 0 && rating <= 5), "rating must be a number between 0 and 5");
    invalid(!(Number.isInteger(ratingCount) && ratingCount >= 1), "ratingCount must be an integer ≥ 1");
    return [toId(targetUserId), { rating, ratingCount }];
}

/**
 * Applies one event to the copy.
 * @param {ReturnType<typeof import("../models/tripSearch.model.js").createTripSearchModel>} search
 * @returns {Promise<boolean>} false when the event changed nothing (late, replayed, or trip missing from the copy)
 */
async function applyEvent(search, event) {
    switch (event.type) {
        case "trip.created":
        case "trip.updated":
            return search.replaceTrip(toSearchDocument(event.id, event.payload, event.occurredAt));
        case "trip.deleted":
            return search.markDeleted(event.id, {
                version: checkVersion(event.payload.version),
                updatedAt: event.occurredAt,
            });
        case "booking.created":
        case "booking.cancelled":
            return search.updateSeats(...toSeatsChange(event));
        case "review.created":
            return (await search.updateDriverRating(...toRatingChange(event))) > 0;
        default:
            throw new InvalidEventError(`type ${event.type} is not handled`);
    }
}

/**
 * The trip-indexer consumer (issue #18): reads events:trips in the trip-indexer group and keeps trips_search in line
 * with Cassandra (docs/bases/mongodb.md, "Le consommateur trip-indexer").
 *
 * - An entry is acknowledged once the copy is written, or once it is known that it never can be: not JSON, outside the
 *   contract, refused by the validation. Those are logged and skipped, instead of being read again forever; the
 *   reindex script repairs the copy.
 * - Any other failure (MongoDB down) acknowledges nothing more: the consumer waits retryMs, then reads its pending
 *   entries again (XREADGROUP … 0) before any new one. Same thing at start: pending entries first.
 * - Replaying an entry changes nothing: every write compares the version of the trip (tripSearch.model.js).
 *
 * @param {{
 *   events: ReturnType<typeof import("../models/tripEvent.model.js").createTripEventReader>,
 *   search?: ReturnType<typeof import("../models/tripSearch.model.js").createTripSearchModel>,
 *   batchSize?: number, blockMs?: number, retryMs?: number,
 *   logger?: { info: Function, error: Function },
 * }} deps Replaced in tests
 */
export function createTripIndexer({
    events,
    search = tripSearchModel,
    batchSize = 100,
    blockMs = 5000,
    retryMs = 5000,
    logger = console,
}) {
    /** @returns {Promise<"applied" | "ignored" | "rejected">} */
    async function handle(entry) {
        try {
            return (await applyEvent(search, parseEntry(entry))) ? "applied" : "ignored";
        } catch (err) {
            if (!(err instanceof InvalidEventError) && !isRefusedByValidation(err)) throw err;
            logger.error(`trip-indexer: entry ${entry.id} skipped: ${err.message}`);
            return "rejected";
        }
    }

    /**
     * Applies entries in stream order, then acknowledges those done, even when a later one failed. When both the entry
     * and the acknowledgement fail, the failure of the entry is the one thrown, the other one is logged: entries left
     * unacknowledged are applied again, which changes nothing.
     * @returns {Promise<{ applied: number, ignored: number, rejected: number }>}
     */
    async function processEntries(entries) {
        const summary = { applied: 0, ignored: 0, rejected: 0 };
        const done = [];
        let failure;
        try {
            for (const entry of entries) {
                summary[await handle(entry)] += 1;
                done.push(entry.id);
            }
        } catch (err) {
            failure = err;
        }
        try {
            await events.ack(done);
        } catch (err) {
            if (!failure) throw err;
            logger.error(`trip-indexer: acknowledgement of ${done.length} entr(ies) failed: ${err.message}`);
        }
        if (failure) throw failure;
        return summary;
    }

    /** Pending entries of this consumer, batch after batch, until none is left. */
    async function processPending() {
        let entries = await events.readPending(batchSize);
        while (entries.length > 0) {
            await processEntries(entries);
            entries = await events.readPending(batchSize);
        }
    }

    async function pause(signal) {
        try {
            await delay(retryMs, undefined, { signal });
        } catch (err) {
            if (err?.name !== "AbortError") throw err;
        }
    }

    return {
        processEntries,
        processPending,

        /**
         * Runs until signal is aborted: the current batch is finished first, a blocked read ends within blockMs.
         * Refuses to start when the validation of trips_search is missing or out of date.
         * @param {{ signal: AbortSignal }} options
         */
        async run({ signal }) {
            await search.checkValidation();
            if (await events.ensureGroup()) logger.info("trip-indexer: group trip-indexer created on events:trips");
            logger.info(`trip-indexer: ${await events.countPending()} entr(ies) pending in the group`);
            let recovering = true;
            while (!signal.aborted) {
                try {
                    if (recovering) await processPending();
                    recovering = false;
                    await processEntries(await events.readNew(batchSize, blockMs));
                } catch (err) {
                    logger.error(`trip-indexer: ${err.message}; pending entries read again in ${retryMs} ms`);
                    recovering = true;
                    await pause(signal);
                }
            }
        },
    };
}
