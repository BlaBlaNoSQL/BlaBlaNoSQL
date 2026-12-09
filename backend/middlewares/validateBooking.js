import { AppError } from "../utils/AppError.js";
import { validatePagination } from "./validate.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { isUuid } from "../utils/isUuid.js";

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

    if (!isUuid(req.params?.id)) {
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
    if (!isUuid(req.params?.id)) {
        throw AppError.validation("Invalid booking id", [{ field: "id", message: "Invalid booking id" }]);
    }
    next();
}

/**
 * Validates pagination query parameters (`limit`, `cursor`) for `GET /api/users/me/bookings`.
 * Stores the validated values on `req.pagination`.
 * @type {import("express").RequestHandler}
 */
export const validateListMyBookings = validatePagination();
