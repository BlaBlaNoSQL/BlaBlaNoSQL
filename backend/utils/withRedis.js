import { AppError } from "./AppError.js";

/** Longest wait for Redis before refusing (docs/securite/jwt.md, "Révocation": about 500 ms). */
export const REDIS_TIMEOUT_MS = 500;

/**
 * Runs a security check that needs Redis. Redis down, failing or too slow gives 503: the check is never skipped
 * (revocation, login attempts). node-redis queues commands while disconnected, hence the timeout.
 * @template T
 * @param {() => Promise<T>} operation
 * @param {number} [timeoutMs]
 * @returns {Promise<T>}
 */
export async function withRedis(operation, timeoutMs = REDIS_TIMEOUT_MS) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
    });
    try {
        return await Promise.race([operation(), timeout]);
    } catch (err) {
        console.error(`Redis: ${err.message}`);
        throw new AppError(503, "SERVICE_UNAVAILABLE", "Service temporarily unavailable");
    } finally {
        clearTimeout(timer);
    }
}
