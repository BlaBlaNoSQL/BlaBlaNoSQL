import jwt from "jsonwebtoken";
import { AppError } from "../utils/AppError.js";
import { tokenRevocationModel } from "../models/tokenRevocation.model.js";

const VALID_ROLES = ["passager", "conducteur", "admin"];

/**
 * Builds the `authenticate` middleware.
 * Verifies the Bearer access token (HS256 only), checks the Redis revocation lists
 * and sets `req.user = { sub, role, jti }`.
 * 401 for any invalid token, 503 if Redis (or anything in the revocation check) fails.
 */
export const createAuthenticate =
    ({ revocationModel = tokenRevocationModel, getSecret = () => process.env.JWT_SECRET } = {}) =>
    async (req, res, next) => {
        const header = req.headers.authorization;

        if (typeof header !== "string" || !header.startsWith("Bearer ")) {
            throw AppError.unauthorized();
        }

        const token = header.slice("Bearer ".length).trim();
        const secret = getSecret();

        if (!secret) {
            throw new Error("JWT_SECRET is not configured");
        }

        let payload;
        try {
            payload = jwt.verify(token, secret, { algorithms: ["HS256"] });
        } catch {
            throw AppError.unauthorized();
        }

        const { sub, role, jti, iat } = payload;
        if (!sub || !jti || !Number.isInteger(iat) || !VALID_ROLES.includes(role)) {
            throw AppError.unauthorized();
        }

        let revoked;
        try {
            revoked = await revocationModel.isRevoked({ jti, sub, iat });
        } catch {
            throw AppError.serviceUnavailable();
        }

        if (revoked) {
            throw AppError.unauthorized();
        }

        req.user = { sub, role, jti };
        next();
    };

export const authenticate = createAuthenticate();
