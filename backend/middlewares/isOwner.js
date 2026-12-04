import { AppError } from "../utils/AppError.js";

/**
 * Restricts a route to the owner of a resource (must run after `authenticate`).
 * `getOwnerId(req)` returns the owner id, or null/undefined if the resource does not exist.
 * 401 if not authenticated, 404 if the resource is missing, 403 if the user is not the owner.
 * No admin bypass: admins are not owners.
 *
 * A route open to the owner **or** an admin (`DELETE /trips/:id`, docs/securite/jwt.md) combines both on the route,
 * so that the rule is written once and not reinvented route by route:
 * ```js
 * const ownerOrAdmin = (getOwnerId) => (req, res, next) =>
 *     req.user?.role === "admin" ? next() : isOwner(getOwnerId)(req, res, next);
 * router.delete("/:id", authenticate, authorize("conducteur", "admin"), ownerOrAdmin(getTripOwnerId), remove);
 * ```
 * (`authorize` keeps the 401 for a missing user; an admin skips the ownership check only on such a route.)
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
