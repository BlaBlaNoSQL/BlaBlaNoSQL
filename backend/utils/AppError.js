export const ErrorCodes = Object.freeze({
    BAD_REQUEST: "BAD_REQUEST",
    VALIDATION_ERROR: "VALIDATION_ERROR",
    UNAUTHORIZED: "UNAUTHORIZED",
    FORBIDDEN: "FORBIDDEN",
    NOT_FOUND: "NOT_FOUND",
    CONFLICT: "CONFLICT",
    PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
    TOO_MANY_REQUESTS: "TOO_MANY_REQUESTS",
    INTERNAL_ERROR: "INTERNAL_ERROR",
});

/**
 * Expected HTTP error, turned into `{ error: { code, message, details? } }` by errorHandler.
 * @example throw new AppError(404, "TRIP_NOT_FOUND", "Trip not found");
 * @example throw AppError.validation("Invalid payload", [{ field: "email", message: "Invalid email" }]);
/**
 * Expected HTTP error, turned into `{ error: { code, message } }` by errorHandler.
 * @example throw new AppError(404, "TRIP_NOT_FOUND", "Trip not found");
 */
export class AppError extends Error {
    /**
     * @param {number} status HTTP status code (400, 401, 403, 404, 409, 429...)
     * @param {string} code Machine-readable error code
     * @param {string} message Human-readable message, safe to send to the client
     * @param {unknown} [details] Optional structured details (e.g. validation errors)
     */
    constructor(status, code, message, details = undefined) {
        super(message);
        this.name = "AppError";
        this.status = status;
        this.code = code;
        if (details !== undefined) {
            this.details = details;
        }
    }

    static badRequest(message = "Bad request", details) {
        return new AppError(400, ErrorCodes.BAD_REQUEST, message, details);
    }

    static validation(message = "Validation failed", details) {
        return new AppError(400, ErrorCodes.VALIDATION_ERROR, message, details);
    }

    static unauthorized(message = "Authentication required") {
        return new AppError(401, ErrorCodes.UNAUTHORIZED, message);
    }

    static forbidden(message = "Insufficient permissions") {
        return new AppError(403, ErrorCodes.FORBIDDEN, message);
    }

    static notFound(message = "Resource not found", code = ErrorCodes.NOT_FOUND) {
        return new AppError(404, code, message);
    }

    static conflict(message = "Resource conflict", code = ErrorCodes.CONFLICT) {
        return new AppError(409, code, message);
    }

    static tooManyRequests(message = "Too many requests") {
        return new AppError(429, ErrorCodes.TOO_MANY_REQUESTS, message);
     */
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
