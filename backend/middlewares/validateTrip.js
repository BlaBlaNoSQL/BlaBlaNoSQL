import { AppError } from "../utils/AppError.js";
import { cityKey } from "../utils/tripKeys.js";
import { checkFields, validateBody, validatePagination } from "./validate.js";

const CITY_MAX_LENGTH = 100;
const LUGGAGE = ["small", "medium", "large"];
const SORTS = ["departureTime", "price"];
export const TRIP_STATUSES = ["planned", "in_progress", "done", "cancelled"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// ISO 8601 in UTC only (docs/api/api-rest.md): a local time would be read in the server's time zone
const UTC_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SIGNED_DECIMAL = /^-?\d+(\.\d+)?$/;
// Bounds keep the values inside what the driver writes as is: a CQL int for seats, a plain decimal for the price
// (String(1e21) is "1e+21", which BigDecimal reads as 1). Seats: a car or a van.
export const PRICE_MAX = 1000;
export const SEATS_MAX = 8;
export const RADIUS_MAX_KM = 100;
// At most 2 decimals, in plain notation (no "1e-7")
const PRICE = /^\d+(\.\d{1,2})?$/;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isNumberIn = (value, min, max) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const optional = (check) => (value) => (value === undefined ? null : check(value));

function checkCity(city) {
    if (typeof city !== "string" || city.trim() === "" || city.trim().length > CITY_MAX_LENGTH) {
        return `City must be 1 to ${CITY_MAX_LENGTH} characters long`;
    }
    // cityKey throws when no Latin letter nor digit is left ("???", "Αθήνα"): such a city has no partition key
    try {
        cityKey(city);
    } catch {
        return "City must contain a Latin letter or a digit";
    }
    return null;
}

/** `{ city, lat, lon }` in WGS 84. */
function checkPlace(place) {
    if (!isObject(place)) return "Must be an object { city, lat, lon }";
    if (!isNumberIn(place.lat, -90, 90)) return "lat must be a number between -90 and 90";
    if (!isNumberIn(place.lon, -180, 180)) return "lon must be a number between -180 and 180";
    return checkCity(place.city);
}

function checkDepartureTime(value) {
    // Date.parse rolls 2099-02-30 over to March 2: compare the date and time read back with the ones sent
    if (
        typeof value !== "string" ||
        !UTC_DATE_TIME.test(value) ||
        Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 16) !== value.slice(0, 16)
    ) {
        return "Must be an ISO 8601 date in UTC, such as 2026-12-18T08:00:00Z";
    }
    return Date.parse(value) > Date.now() ? null : "Must be in the future";
}

function checkOptions(options) {
    if (!isObject(options)) return "Must be an object { pets, smoking, luggage }";
    if (![undefined, true, false].includes(options.pets)) return "pets must be a boolean";
    if (![undefined, true, false].includes(options.smoking)) return "smoking must be a boolean";
    if (options.luggage !== undefined && !LUGGAGE.includes(options.luggage)) {
        return `luggage must be one of: ${LUGGAGE.join(", ")}`;
    }
    return null;
}

const checkPrice = (price) =>
    isNumberIn(price, 0, PRICE_MAX) && PRICE.test(String(price))
        ? null
        : `Must be a number from 0 to ${PRICE_MAX}, with at most 2 decimals`;

const checkSeatsTotal = (seats) =>
    Number.isInteger(seats) && seats >= 1 && seats <= SEATS_MAX ? null : `Must be an integer from 1 to ${SEATS_MAX}`;

const checkStatus = (status) => (TRIP_STATUSES.includes(status) ? null : `Must be one of: ${TRIP_STATUSES.join(", ")}`);

const checkPublishFields = validateBody({
    origin: checkPlace,
    destination: checkPlace,
    departureTime: checkDepartureTime,
    price: checkPrice,
    seatsTotal: checkSeatsTotal,
    options: optional(checkOptions),
});

/**
 * POST /trips. Nested objects are rebuilt by the service from their known fields only.
 * @type {import("express").RequestHandler}
 */
export const validatePublishTrip = (req, res, next) =>
    checkPublishFields(req, res, () => {
        // Compared on the keys: "Saint-Étienne" and "saint etienne" are the same city
        if (cityKey(req.body.origin.city) === cityKey(req.body.destination.city)) {
            throw AppError.validation("Invalid payload", [
                { field: "destination", message: "Must be another city than the origin" },
            ]);
        }
        next();
    });

/** `:id` of /trips/:id must be a UUID: anything else cannot name a trip. */
export const validateTripId = (req, res, next) => {
    if (!UUID_PATTERN.test(req.params.id)) {
        throw AppError.validation("Invalid payload", [{ field: "id", message: "Must be a UUID" }]);
    }
    next();
};

const UPDATE_RULES = {
    origin: optional(checkPlace),
    destination: optional(checkPlace),
    departureTime: optional(checkDepartureTime),
    price: optional(checkPrice),
    seatsTotal: optional(checkSeatsTotal),
    status: optional(checkStatus),
    options: optional(checkOptions),
};

/**
 * PUT /trips/:id. Validates `:id` (UUID) and a non-empty partial/complete update payload.
 * Keeps only the provided whitelisted fields on `req.body`.
 * @type {import("express").RequestHandler}
 */
export const validateUpdateTrip = (req, res, next) => {
    validateTripId(req, res, () => {
        const checked = checkFields(req.body ?? {}, UPDATE_RULES);
        const updates = Object.fromEntries(Object.entries(checked).filter(([, value]) => value !== undefined));

        if (Object.keys(updates).length === 0) {
            throw AppError.validation("Invalid payload", [{ field: "body", message: "At least one field must be provided" }]);
        }
        if (updates.origin && updates.destination && cityKey(updates.origin.city) === cityKey(updates.destination.city)) {
            throw AppError.validation("Invalid payload", [
                { field: "destination", message: "Must be another city than the origin" },
            ]);
        }

        req.body = updates;
        next();
    });
};

function checkDay(day) {
    // new Date() rolls 2026-02-31 over to March: compare back to reject impossible dates
    if (typeof day !== "string" || !DAY.test(day) || !new Date(`${day}T00:00:00Z`).toISOString().startsWith(day)) {
        return "Must be a date YYYY-MM-DD";
    }
    return null;
}

function checkNumericQueryIn(value, min, max, label, { exclusiveMin = false } = {}) {
    if (typeof value !== "string" || !SIGNED_DECIMAL.test(value)) return label;
    const num = Number(value);
    const aboveMin = exclusiveMin ? num > min : num >= min;
    return Number.isFinite(num) && aboveMin && num <= max ? null : label;
}

// shortcut: minRating, pets, smoking, luggage and sort=rating need MongoDB trips_search; refused until it is plugged in
const notSupportedYet = (value) => (value === undefined ? null : "Not supported yet");

/**
 * GET /trips/search. Query values are strings: they are checked, then converted. Unknown parameters are ignored.
 * Express 5 makes req.query a getter, hence the own property that replaces it.
 * @type {import("express").RequestHandler}
 */
export const validateSearchTrips = (req, res, next) => {
    const raw = checkFields(req.query, {
        from: checkCity,
        to: checkCity,
        date: checkDay,
        priceMax: optional((v) => (typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? null : "Must be a number ≥ 0")),
        seatsMin: optional((v) => (typeof v === "string" && /^[1-9]\d{0,2}$/.test(v) ? null : "Must be an integer ≥ 1")),
        sort: optional((v) => (SORTS.includes(v) ? null : `Must be one of: ${SORTS.join(", ")}`)),
        minRating: notSupportedYet,
        pets: notSupportedYet,
        smoking: notSupportedYet,
        luggage: notSupportedYet,
    });
    const query = {
        from: raw.from,
        to: raw.to,
        date: raw.date,
        priceMax: raw.priceMax === undefined ? undefined : Number(raw.priceMax),
        seatsMin: raw.seatsMin === undefined ? undefined : Number(raw.seatsMin),
        sort: raw.sort ?? "departureTime",
    };
    Object.defineProperty(req, "query", { value: query });
    next();
};

/**
 * GET /trips/nearby. Validates coordinates (`lat`, `lon`), bounded `radiusKm` and optional filters.
 * @type {import("express").RequestHandler}
 */
export const validateNearbyTrips = (req, res, next) => {
    const raw = checkFields(req.query ?? {}, {
        lat: (v) => checkNumericQueryIn(v, -90, 90, "lat must be a number between -90 and 90"),
        lon: (v) => checkNumericQueryIn(v, -180, 180, "lon must be a number between -180 and 180"),
        radiusKm: (v) =>
            checkNumericQueryIn(v, 0, RADIUS_MAX_KM, `radiusKm must be a number > 0 and <= ${RADIUS_MAX_KM}`, {
                exclusiveMin: true,
            }),
        date: optional(checkDay),
        priceMax: optional((v) => (typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? null : "Must be a number ≥ 0")),
        seatsMin: optional((v) => (typeof v === "string" && /^[1-9]\d{0,2}$/.test(v) ? null : "Must be an integer ≥ 1")),
        sort: optional((v) => (SORTS.includes(v) ? null : `Must be one of: ${SORTS.join(", ")}`)),
        minRating: notSupportedYet,
        pets: notSupportedYet,
        smoking: notSupportedYet,
        luggage: notSupportedYet,
    });
    const query = {
        lat: Number(raw.lat),
        lon: Number(raw.lon),
        radiusKm: Number(raw.radiusKm),
        date: raw.date,
        priceMax: raw.priceMax === undefined ? undefined : Number(raw.priceMax),
        seatsMin: raw.seatsMin === undefined ? undefined : Number(raw.seatsMin),
        sort: raw.sort ?? "departureTime",
    };
    Object.defineProperty(req, "query", { value: query });
    next();
};

/**
 * GET /users/me/trips. Validates cursor pagination query parameters (`limit`, `cursor`).
 * @type {import("express").RequestHandler}
 */
export const validateListMyTrips = validatePagination();
