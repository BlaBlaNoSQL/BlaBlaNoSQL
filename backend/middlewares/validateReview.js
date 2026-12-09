import { AppError } from "../utils/AppError.js";
import { isUuid } from "../utils/isUuid.js";
import { checkFields, validatePagination } from "./validate.js";

export const COMMENT_MAX_LENGTH = 500;

const checkComment = (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || value.trim().length > COMMENT_MAX_LENGTH) {
        return `Comment must be at most ${COMMENT_MAX_LENGTH} characters long`;
    }
    return null;
};

/**
 * Validates `:id` path parameter as a UUID.
 * @type {import("express").RequestHandler}
 */
export function validateUuidParam(req, res, next) {
    if (!isUuid(req.params?.id)) {
        throw AppError.validation("Invalid payload", [{ field: "id", message: "Must be a UUID" }]);
    }
    next();
}

/**
 * Validates `POST /api/trips/:id/reviews`: trip UUID, targetUserId (UUID), rating (integer 1..5), optional comment.
 * Strips unknown fields and normalizes blank/missing comment to `null`.
 * @type {import("express").RequestHandler}
 */
export function validateCreateReview(req, res, next) {
    const details = [];
    if (!isUuid(req.params?.id)) {
        details.push({ field: "id", message: "Must be a UUID" });
    }

    let body;
    try {
        body = checkFields(req.body ?? {}, {
            targetUserId: (value) => (isUuid(value) ? null : "Must be a UUID"),
            rating: (value) => (Number.isInteger(value) && value >= 1 && value <= 5 ? null : "Must be an integer from 1 to 5"),
            comment: checkComment,
        });
    } catch (err) {
        if (err instanceof AppError && Array.isArray(err.details)) {
            details.push(...err.details);
        } else {
            throw err;
        }
    }

    if (details.length > 0) {
        throw AppError.validation("Invalid payload", details);
    }

    const trimmedComment = typeof body.comment === "string" ? body.comment.trim() : "";
    req.body = {
        targetUserId: body.targetUserId,
        rating: body.rating,
        comment: trimmedComment === "" ? null : trimmedComment,
    };
    next();
}

const paginateReviews = validatePagination();

/**
 * Validates `GET /api/users/:id/reviews`: user UUID and cursor pagination (`limit`, `cursor`).
 * @type {import("express").RequestHandler}
 */
export function validateListUserReviews(req, res, next) {
    validateUuidParam(req, res, () => paginateReviews(req, res, next));
}

export const RATING_ROLES = ["driver", "passenger"];

/**
 * Validates `GET /api/users/:id/rating`: user UUID and optional `role` (`driver` by default, or `passenger`).
 * @type {import("express").RequestHandler}
 */
export function validateGetRating(req, res, next) {
    validateUuidParam(req, res, () => {
        const role = req.query?.role;
        if (role !== undefined && !RATING_ROLES.includes(role)) {
            throw AppError.validation("Invalid query parameters", [
                { field: "role", message: `Must be one of: ${RATING_ROLES.join(", ")}` },
            ]);
        }
        next();
    });
}
