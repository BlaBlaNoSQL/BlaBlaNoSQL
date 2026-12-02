import { STATUS_CODES } from "node:http";
import { AppError } from "../utils/AppError.js";

/**
 * Turns an HTTP status into a machine-readable code: 413 -> "PAYLOAD_TOO_LARGE".
 * @param {number} status
 */
function codeFromStatus(status) {
    return (STATUS_CODES[status] ?? "Bad Request").toUpperCase().replace(/\W+/g, "_");
}

/**
 * Last middleware: the only place that formats error responses.
 * @type {import("express").ErrorRequestHandler}
 */
export function errorHandler(err, req, res, next) {
    // Response already started (e.g. streaming): only Express can close the connection
    if (res.headersSent) {
        return next(err);
    }
    if (err instanceof AppError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    }
    // express.json() errors (malformed JSON, body too large) carry a 4xx status and a safe message
    const status = err?.status;
    if (Number.isInteger(status) && status >= 400 && status < 500 && err.expose !== false) {
        return res.status(status).json({ error: { code: codeFromStatus(status), message: err.message } });
    }
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
}
