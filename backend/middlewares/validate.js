import { AppError } from "../utils/AppError.js";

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
