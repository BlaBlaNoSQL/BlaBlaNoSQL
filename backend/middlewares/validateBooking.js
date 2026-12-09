import { AppError } from "../utils/AppError.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_CURSOR_LENGTH = 512;
/** The Cassandra driver gives its page state as a hexadecimal string; anything else would make the driver fail (500). */
const CURSOR_PATTERN = /^[0-9a-f]+$/i;

/**
 * Validates path parameter `:id` (trip UUID) and optional body `{ seats }` (default 1, integer >= 1).
 * Whitelists `req.body` to `{ seats }` so unknown fields are ignored.
 * @type {import("express").RequestHandler}
 */
export function validateCreateBooking(req, res, next) {
    const details = [];

    if (typeof req.params?.id !== "string" || !UUID_PATTERN.test(req.params.id)) {
        details.push({ field: "id", message: "Invalid trip id" });
    }

    const rawSeats = req.body?.seats;
    const seats = rawSeats === undefined ? 1 : rawSeats;
    if (!Number.isInteger(seats) || seats < 1) {
        details.push({ field: "seats", message: "Seats must be an integer greater than or equal to 1" });
    }

    if (details.length > 0) {
        throw AppError.validation("Invalid payload", details);
    }

    req.body = { seats };
    next();
}

/**
 * Validates path parameter `:id` (booking UUID) of `DELETE /api/bookings/:id`.
 * @type {import("express").RequestHandler}
 */
export function validateCancelBooking(req, res, next) {
    if (typeof req.params?.id !== "string" || !UUID_PATTERN.test(req.params.id)) {
        throw AppError.validation("Invalid booking id", [{ field: "id", message: "Invalid booking id" }]);
    }
    next();
}

/**
 * Validates pagination query parameters (`limit`, `cursor`) for `GET /api/users/me/bookings`.
 * Stores the validated values on `req.pagination`.
 * @type {import("express").RequestHandler}
 */
export function validateListMyBookings(req, res, next) {
    const details = [];
    const rawLimit = req.query?.limit;
    let limit = DEFAULT_LIMIT;

    if (rawLimit !== undefined) {
        if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit)) {
            details.push({ field: "limit", message: `Limit must be an integer between 1 and ${MAX_LIMIT}` });
        } else {
            limit = Number.parseInt(rawLimit, 10);
            if (limit < 1 || limit > MAX_LIMIT) {
                details.push({ field: "limit", message: `Limit must be an integer between 1 and ${MAX_LIMIT}` });
            }
        }
    }

    const rawCursor = req.query?.cursor;
    let cursor;
    if (rawCursor !== undefined) {
        if (typeof rawCursor !== "string" || rawCursor.length > MAX_CURSOR_LENGTH || !CURSOR_PATTERN.test(rawCursor)) {
            details.push({ field: "cursor", message: "Invalid pagination cursor" });
        } else {
            cursor = rawCursor;
        }
    }

    if (details.length > 0) {
        throw AppError.validation("Invalid query parameters", details);
    }

    req.pagination = { limit, cursor };
    next();
}
