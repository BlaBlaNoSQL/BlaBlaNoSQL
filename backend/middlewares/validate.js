import { AppError } from "../utils/AppError.js";

const CURSOR_PATTERN = /^[0-9a-f]+$/i;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_CURSOR_LENGTH = 512;

/**
 * Checks `source` field by field and returns only the checked fields (whitelist).
 * @param {Record<string, unknown>} source
 * @param {Record<string, (value: any) => string | null>} rules Each rule returns an error message, or null when valid
 * @returns {Record<string, unknown>}
 * @throws {AppError} 400 VALIDATION_ERROR with one detail per invalid field
 */
export function checkFields(source, rules) {
    const details = Object.entries(rules)
        .map(([field, check]) => ({ field, message: check(source[field]) }))
        .filter(({ message }) => message !== null);
    if (details.length > 0) throw AppError.validation("Invalid payload", details);
    return Object.fromEntries(Object.keys(rules).map((field) => [field, source[field]]));
}

/**
 * Builds a middleware that checks req.body with `rules`, then keeps only the checked fields.
 * @param {Record<string, (value: any) => string | null>} rules
 * @returns {import("express").RequestHandler}
 */
export function validateBody(rules) {
    return (req, res, next) => {
        req.body = checkFields(req.body ?? {}, rules);
        next();
    };
}

/**
 * Builds a middleware that validates cursor pagination query parameters (`limit`, `cursor`)
 * and stores the validated values on `req.pagination`.
 * @param {{ defaultLimit?: number, maxLimit?: number, maxCursorLength?: number }} [options]
 * @returns {import("express").RequestHandler}
 */
export function validatePagination({
    defaultLimit = DEFAULT_LIMIT,
    maxLimit = MAX_LIMIT,
    maxCursorLength = MAX_CURSOR_LENGTH,
} = {}) {
    return (req, res, next) => {
        const details = [];
        const rawLimit = req.query?.limit;
        let limit = defaultLimit;

        if (rawLimit !== undefined) {
            if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit)) {
                details.push({ field: "limit", message: `Limit must be an integer between 1 and ${maxLimit}` });
            } else {
                limit = Number.parseInt(rawLimit, 10);
                if (limit < 1 || limit > maxLimit) {
                    details.push({ field: "limit", message: `Limit must be an integer between 1 and ${maxLimit}` });
                }
            }
        }

        const rawCursor = req.query?.cursor;
        let cursor;
        if (rawCursor !== undefined) {
            if (typeof rawCursor !== "string" || rawCursor.length > maxCursorLength || !CURSOR_PATTERN.test(rawCursor)) {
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
    };
}
