import { AppError } from "../utils/AppError.js";

/** Most live streams one user may keep open (docs/securite/jwt.md). */
export const MAX_STREAMS_PER_USER = 5;

// A timer cannot wait longer than 2^31 - 1 ms (about 24 days)
const MAX_DELAY_MS = 2 ** 31 - 1;

/**
 * Limits the streams a user keeps open at once: one forgotten tab or a loop of reconnections must not hold
 * a Redis subscription per attempt. 429 beyond `max`. Counted in this process only (one API instance).
 * Must run after `authenticate`; the slot is released when the response closes, however it ends.
 * @param {{ max?: number }} [options]
 * @returns {import("express").RequestHandler}
 */
export function limitStreams({ max = MAX_STREAMS_PER_USER } = {}) {
    /** @type {Map<string, number>} */
    const open = new Map();

    return (req, res, next) => {
        if (!req.user) {
            throw AppError.unauthorized();
        }

        const userId = String(req.user.sub);
        const count = open.get(userId) ?? 0;
        if (count >= max) {
            throw AppError.tooManyRequests("Too many open streams");
        }

        open.set(userId, count + 1);
        res.once("close", () => {
            const left = (open.get(userId) ?? 1) - 1;
            if (left > 0) open.set(userId, left);
            else open.delete(userId);
        });
        next();
    };
}

/**
 * Ends the stream when the access token expires. `authenticate` only checks the token when the stream opens: without
 * this, a stream would outlive its token, and go on after a logout, a ban or a cancelled booking. The client opens
 * a new stream with a refreshed token. Must run after `authenticate` (needs `req.user.exp`, in seconds).
 * @param {{ now?: () => number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [deps] Replaced in tests
 * @returns {import("express").RequestHandler}
 */
export function closeAtTokenExpiry({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    return (req, res, next) => {
        if (!Number.isFinite(req.user?.exp)) {
            throw AppError.unauthorized();
        }

        const delay = Math.min(Math.max(req.user.exp * 1000 - now(), 0), MAX_DELAY_MS);
        const timer = setTimer(() => res.end(), delay);
        timer.unref?.();
        res.once("close", () => clearTimer(timer));
        next();
    };
}
