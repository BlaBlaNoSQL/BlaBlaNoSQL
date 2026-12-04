import { AppError, ErrorCodes } from "../utils/AppError.js";

/**
 * Formats an error payload in the common API structure.
 * @param {string} code
 * @param {string} message
 * @param {unknown} [details]
 */
function formatError(code, message, details) {
    const error = { code, message };
    if (details !== undefined) {
        error.details = details;
    }
    return { error };
}

/**
 * Fallback middleware for unmatched routes.
 * @type {import("express").RequestHandler}
 */
export function notFoundHandler() {
    throw AppError.notFound("Route not found");
}
import { AppError } from "../utils/AppError.js";

/**
 * Last middleware: the only place that formats error responses.
 * @type {import("express").ErrorRequestHandler}
 */
// eslint-disable-next-line no-unused-vars -- Express needs 4 parameters to detect an error handler
export function errorHandler(err, req, res, next) {
    if (err instanceof AppError) {
        return res.status(err.status).json(formatError(err.code, err.message, err.details));
    }
    if (err?.type === "entity.too.large") {
        return res.status(413).json(formatError(ErrorCodes.PAYLOAD_TOO_LARGE, "Request body is too large"));
    }
    // express.json() errors (malformed JSON, etc.) carry a 4xx status and a safe message
    if (err?.status >= 400 && err.status < 500) {
        return res.status(err.status).json(formatError(ErrorCodes.BAD_REQUEST, err.message));
    }
    console.error(err);
    res.status(500).json(formatError(ErrorCodes.INTERNAL_ERROR, "Internal server error"));
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    }
    // express.json() errors (malformed JSON, body too large) carry a 4xx status and a safe message
    if (err.status >= 400 && err.status < 500) {
        return res.status(err.status).json({ error: { code: "BAD_REQUEST", message: err.message } });
    }
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
}
