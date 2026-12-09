import { AppError } from "../utils/AppError.js";

// conducteur inherits everything a passager can do; admin is separate.
const INHERITED_ROLES = {
    conducteur: ["conducteur", "passager"],
};

const getEffectiveRoles = (role) => INHERITED_ROLES[role] ?? [role];

/**
 * Restricts a route to the given roles (must run after `authenticate`).
 * 401 if there is no authenticated user, 403 if the role is not allowed.
 */
export const authorize =
    (...allowedRoles) =>
    (req, res, next) => {
        if (!req.user) {
            throw AppError.unauthorized();
        }

        const effectiveRoles = getEffectiveRoles(req.user.role);

        if (!allowedRoles.some((role) => effectiveRoles.includes(role))) {
            throw AppError.forbidden();
        }

        next();
    };
