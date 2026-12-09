import { redisClient } from "../config/redis.js";

/** Lifetime of a refresh token, in seconds (docs/securite/jwt.md, "Jeton"). */
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;

const refreshKey = (jti) => `jwt:refresh:${jti}`;
const usedKey = (jti) => `jwt:refresh-used:${jti}`;

/**
 * Refresh tokens in Redis (docs/bases/redis.md). The token sent to the browser is its own `jti`: an opaque random
 * string, the only way to find the key. Dates are Unix seconds.
 * @param {() => ReturnType<typeof import("redis").createClient> | undefined} getClient Read at call time
 */
export function createRefreshTokenModel(getClient) {
    return {
        /**
         * Stores a new refresh token for seven days.
         * @param {string} jti
         * @param {{ userId: string, role: string, issuedAt: number }} token
         */
        async create(jti, { userId, role, issuedAt }) {
            const value = JSON.stringify({ user_id: userId, role, issued_at: issuedAt });
            await getClient().set(refreshKey(jti), value, { expiration: { type: "EX", value: REFRESH_TTL_SECONDS } });
        },

        /**
         * Reads a refresh token without touching it (logout).
         * @param {string} jti
         * @returns {Promise<{ userId: string, role: string, issuedAt: number } | null>} null when unknown or expired
         */
        async find(jti) {
            return toToken(await getClient().get(refreshKey(jti)));
        },

        /**
         * Reads and deletes a refresh token in one command (`GETDEL`): of two requests sending the same token at the
         * same time, only one gets it.
         * @param {string} jti
         * @returns {Promise<{ userId: string, role: string, issuedAt: number } | null>} null when unknown or expired
         */
        async consume(jti) {
            return toToken(await getClient().getDel(refreshKey(jti)));
        },

        /** @param {string} jti */
        async remove(jti) {
            await getClient().del(refreshKey(jti));
        },

        /**
         * Remembers a used token until it would have expired, to recognize it if it comes back.
         * @param {string} jti
         * @param {{ userId: string, usedAt: number }} usage
         * @param {number} expiresAt Expiration of the used token, Unix seconds
         */
        async markUsed(jti, { userId, usedAt }, expiresAt) {
            const value = JSON.stringify({ user_id: userId, used_at: usedAt });
            await getClient().set(usedKey(jti), value, { expiration: { type: "EXAT", value: expiresAt } });
        },

        /**
         * @param {string} jti
         * @returns {Promise<{ userId: string, usedAt: number } | null>} null when this token was never used
         */
        async findUsed(jti) {
            const raw = await getClient().get(usedKey(jti));
            if (raw === null) return null;
            const { user_id: userId, used_at: usedAt } = JSON.parse(raw);
            return { userId, usedAt };
        },
    };
}

function toToken(raw) {
    if (raw === null) return null;
    const { user_id: userId, role, issued_at: issuedAt } = JSON.parse(raw);
    return { userId, role, issuedAt };
}

export const refreshTokenModel = createRefreshTokenModel(() => redisClient);
