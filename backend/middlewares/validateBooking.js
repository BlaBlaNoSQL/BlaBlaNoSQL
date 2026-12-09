import { AppError } from "../utils/AppError.js";
import { validatePagination } from "./validate.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
 * Validates pagination query parameters (`limit`, `cursor`) for `GET /api/users/me/bookings`.
 * Stores the validated values on `req.pagination`.
 * @type {import("express").RequestHandler}
 */
export const validateListMyBookings = validatePagination();
