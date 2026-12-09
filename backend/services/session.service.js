import { randomBytes } from "node:crypto";
import { REFRESH_TTL_SECONDS, refreshTokenModel } from "../models/refreshToken.model.js";
import { tokenRevocationModel } from "../models/tokenRevocation.model.js";
import { AppError } from "../utils/AppError.js";
import { withRedis } from "../utils/withRedis.js";
import { tokenService } from "./token.service.js";

/** A refresh token seen again within this delay is two tabs racing, not a theft (docs/securite/jwt.md). */
export const REUSE_GRACE_SECONDS = 10;

// 32 random bytes in base64url: anything else cannot be one of our tokens, and never reaches Redis
const REFRESH_TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

const INVALID_REFRESH = "Invalid or expired refresh token";

/**
 * Sessions: the refresh token and its rotation, the logout (docs/securite/jwt.md, "Jeton" and "Révocation").
 * @param {{ refreshes?: typeof refreshTokenModel, revocation?: typeof tokenRevocationModel,
 *   tokens?: typeof tokenService, now?: () => number, newToken?: () => string }} [deps] Replaced in tests
 */
export function createSessionService({
    refreshes = refreshTokenModel,
    revocation = tokenRevocationModel,
    tokens = tokenService,
    now = () => Math.floor(Date.now() / 1000),
    newToken = () => randomBytes(32).toString("base64url"),
} = {}) {
    const isWellFormed = (token) => typeof token === "string" && REFRESH_TOKEN_FORMAT.test(token);

    /** Creates the refresh token first: if Redis fails, no access token leaves without its session. */
    async function open({ userId, role }) {
        const refreshToken = newToken();
        await withRedis(() => refreshes.create(refreshToken, { userId, role, issuedAt: now() }));
        return { accessToken: tokens.sign({ userId, role }), refreshToken };
    }

    return {
        open,

        /**
         * Replaces a refresh token by a new one (rotation); the old one works once.
         * @param {string | undefined} refreshToken Value of the cookie
         * @returns {Promise<{ accessToken: string, refreshToken: string }>}
         * @throws {AppError} 401 unknown, expired, used or revoked token; 503 Redis down
         */
        async refresh(refreshToken) {
            if (!isWellFormed(refreshToken)) throw AppError.unauthorized(INVALID_REFRESH);

            const token = await withRedis(() => refreshes.consume(refreshToken));
            if (!token) {
                // Gone, but maybe used before: coming back after the grace delay means someone copied it
                const used = await withRedis(() => refreshes.findUsed(refreshToken));
                if (used && now() - used.usedAt > REUSE_GRACE_SECONDS) {
                    await withRedis(() => revocation.revokeAllForUser(used.userId));
                }
                throw AppError.unauthorized(INVALID_REFRESH);
            }

            const usage = { userId: token.userId, usedAt: now() };
            await withRedis(() => refreshes.markUsed(refreshToken, usage, token.issuedAt + REFRESH_TTL_SECONDS));
            // Same check as an access token: a refresh issued before a revocation of the user is refused
            const revoked = await withRedis(() =>
                revocation.isRevoked({ jti: refreshToken, sub: token.userId, iat: token.issuedAt }),
            );
            if (revoked) throw AppError.unauthorized(INVALID_REFRESH);

            return open({ userId: token.userId, role: token.role });
        },

        /**
         * Revokes the access token until it expires and deletes the refresh token of the cookie, if it is this user's.
         * @param {{ claims: { sub: string, jti: string, exp: number }, refreshToken?: string }} session
         * @throws {AppError} 503 Redis down
         */
        async close({ claims, refreshToken }) {
            await withRedis(() => revocation.revoke(claims.jti, claims.exp));
            if (!isWellFormed(refreshToken)) return;
            const token = await withRedis(() => refreshes.find(refreshToken));
            if (token?.userId === claims.sub) await withRedis(() => refreshes.remove(refreshToken));
        },
    };
}

export const sessionService = createSessionService();
