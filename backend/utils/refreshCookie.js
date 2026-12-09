import { REFRESH_TTL_SECONDS } from "../models/refreshToken.model.js";

export const REFRESH_COOKIE = "refresh_token";

// Path /api/auth, not /api/auth/refresh: the browser must send the cookie to /api/auth/logout too (docs/securite/jwt.md).
// Secure: Chrome and Firefox accept it on http://localhost, Safari does not (use another browser in local).
const OPTIONS = { httpOnly: true, secure: true, sameSite: "strict", path: "/api/auth" };

/**
 * @param {import("express").Response} res
 * @param {string} token
 */
export function setRefreshCookie(res, token) {
    res.cookie(REFRESH_COOKIE, token, { ...OPTIONS, maxAge: REFRESH_TTL_SECONDS * 1000 });
}

/** @param {import("express").Response} res */
export function clearRefreshCookie(res) {
    res.clearCookie(REFRESH_COOKIE, OPTIONS);
}

/**
 * Reads the refresh cookie from the Cookie header (no cookie-parser needed for a single cookie).
 * @param {import("express").Request} req
 * @returns {string | undefined}
 */
export function readRefreshCookie(req) {
    for (const part of (req.get("cookie") ?? "").split(";")) {
        const [name, ...value] = part.trim().split("=");
        if (name === REFRESH_COOKIE) return value.join("=");
    }
    return undefined;
}
