import { redisClient } from "../config/redis.js";

/** Lifetime of a refresh token, in seconds: after it, every token issued before a revocation has expired. */
export const REVOKE_ALL_TTL_SECONDS = 7 * 24 * 60 * 60;

const revokedKey = (jti) => `jwt:revoked:${jti}`;
const revokedBeforeKey = (userId) => `jwt:revoked-before:${userId}`;

/**
 * Access token revocation in Redis (docs/securite/jwt.md, docs/bases/redis.md). Dates are Unix seconds, like `iat`
 * and `exp` in the token.
 * @param {() => ReturnType<typeof import("redis").createClient> | undefined} getClient Read at call time
 * @param {() => number} [now] Current Unix time in seconds (replaced in tests)
 */
export function createTokenRevocationModel(getClient, now = () => Math.floor(Date.now() / 1000)) {
    return {
        /**
         * Revokes one access token until it expires (logout). An already expired token needs no key.
         * @param {string} jti Token id
         * @param {number} exp Token expiration, Unix seconds
         */
        async revoke(jti, exp) {
            if (exp <= now()) return;
            await getClient().set(revokedKey(jti), "1", { expiration: { type: "EXAT", value: exp } });
        },

        /**
         * Revokes every token of a user issued up to now (stolen refresh token, deleted or banned account).
         * @param {string} userId
         */
        async revokeAllForUser(userId) {
            await getClient().set(revokedBeforeKey(userId), String(now()), {
                expiration: { type: "EX", value: REVOKE_ALL_TTL_SECONDS },
            });
        },

        /**
         * Tells whether a token is revoked, in one round trip. A token issued in the very second of a revocation is
         * refused too: `iat` has no finer precision, and refusing is the safe side (the user logs in again).
         * @param {{ jti: string, sub: string, iat: number }} claims Verified claims of the token
         * @returns {Promise<boolean>}
         */
        async isRevoked({ jti, sub, iat }) {
            const [revoked, revokedBefore] = await getClient().mGet([revokedKey(jti), revokedBeforeKey(sub)]);
            if (revoked !== null) return true;
            return revokedBefore !== null && iat <= Number(revokedBefore);
        },
    };
}

export const tokenRevocationModel = createTokenRevocationModel(() => redisClient);
