import { AppError } from "../utils/AppError.js";

/**
 * Restricts a route to the owner of a resource (must run after `authenticate`).
 * `getOwnerId(req)` returns the owner id, or null/undefined if the resource does not exist.
 * 401 if not authenticated, 404 if the resource is missing, 403 if the user is not the owner.
 * No admin bypass: admins are not owners.
 */
export const isOwner = (getOwnerId) => async (req, res, next) => {
    if (!req.user) {
        throw AppError.unauthorized();
    }

    const ownerId = await getOwnerId(req);

    if (ownerId === null || ownerId === undefined) {
        throw AppError.notFound("Resource not found");
    }

    if (String(ownerId) !== String(req.user.sub)) {
        throw AppError.forbidden();
    }

    next();
};
