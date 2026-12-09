import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { requireEnv } from "../config/env.js";
import { tokenRevocationModel } from "../models/tokenRevocation.model.js";
import { AppError } from "../utils/AppError.js";
import { withRedis } from "../utils/withRedis.js";

const ALGORITHM = "HS256";

/** JWT_SECRET, read at call time; refused under 32 characters (docs/securite/jwt.md). */
function secret() {
    const value = requireEnv("JWT_SECRET");
    if (value.length < 32) throw new Error("JWT_SECRET must be at least 32 characters long");
    return value;
}

/**
 * Access tokens (docs/securite/jwt.md, "Jeton"): HS256, claims sub, role, jti, iat, exp, no personal data.
 * @param {{ revocation?: { isRevoked(claims: object): Promise<boolean>, revoke(jti: string, exp: number): Promise<void> } }} [deps]
 *   Replaced in tests
 */
export function createTokenService({ revocation = tokenRevocationModel } = {}) {
    return {
        /**
         * @param {{ userId: string, role: string }} user
         * @returns {string} Signed access token
         */
        sign({ userId, role }) {
            return jwt.sign({ role }, secret(), {
                algorithm: ALGORITHM,
                subject: userId,
                jwtid: randomUUID(),
                expiresIn: process.env.JWT_EXPIRES_IN ?? "15m",
            });
        },

        /**
         * Checks signature, algorithm, expiry and revocation.
         * @param {string} token
         * @returns {Promise<{ sub: string, role: string, jti: string, exp: number }>}
         * @throws {AppError} 401 for a bad, expired or revoked token, 503 when Redis does not answer
         */
        async verify(token) {
            let claims;
            try {
                claims = jwt.verify(token, secret(), { algorithms: [ALGORITHM] });
            } catch (err) {
                if (err instanceof jwt.JsonWebTokenError) throw AppError.unauthorized("Invalid or expired token");
                throw err;
            }
            if (typeof claims.sub !== "string" || typeof claims.jti !== "string" || typeof claims.role !== "string") {
                throw AppError.unauthorized("Invalid or expired token");
            }
            if (await withRedis(() => revocation.isRevoked(claims))) {
                throw AppError.unauthorized("Invalid or expired token");
            }
            return { sub: claims.sub, role: claims.role, jti: claims.jti, exp: claims.exp };
        },

        /**
         * Revokes a verified access token until it expires (logout).
         * @param {{ jti: string, exp: number }} claims As returned by verify
         * @throws {AppError} 503 when Redis does not answer
         */
        async revoke({ jti, exp }) {
            await withRedis(() => revocation.revoke(jti, exp));
        },
    };
}

export const tokenService = createTokenService();
