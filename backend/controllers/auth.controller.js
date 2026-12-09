import { authService } from "../services/auth.service.js";
import { sessionService } from "../services/session.service.js";
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from "../utils/refreshCookie.js";

/**
 * HTTP side of the authentication routes; the body is already validated and whitelisted.
 * The refresh token only travels in a cookie, the access token only in the body.
 * @param {typeof authService} [service] Replaced in tests
 * @param {typeof sessionService} [sessions] Replaced in tests
 */
export function createAuthController(service = authService, sessions = sessionService) {
    return {
        /** @type {import("express").RequestHandler} */
        async register(req, res) {
            res.status(201).json(await service.register(req.body));
        },

        /** @type {import("express").RequestHandler} */
        async login(req, res) {
            const { accessToken, refreshToken } = await service.login({ ...req.body, ip: req.ip });
            setRefreshCookie(res, refreshToken);
            res.json({ accessToken });
        },

        /** @type {import("express").RequestHandler} */
        async refresh(req, res) {
            const { accessToken, refreshToken } = await sessions.refresh(readRefreshCookie(req));
            setRefreshCookie(res, refreshToken);
            res.json({ accessToken });
        },

        /** @type {import("express").RequestHandler} */
        async logout(req, res) {
            await sessions.close({ claims: req.user, refreshToken: readRefreshCookie(req) });
            clearRefreshCookie(res);
            res.status(204).end();
        },

        /** @type {import("express").RequestHandler} */
        async me(req, res) {
            res.json(await service.getProfile(req.user.sub));
        },
    };
}

export const authController = createAuthController();
