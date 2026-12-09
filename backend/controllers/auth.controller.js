import { authService } from "../services/auth.service.js";
import { tokenService } from "../services/token.service.js";

/**
 * HTTP side of the authentication routes; the body is already validated and whitelisted.
 * @param {typeof authService} [service] Replaced in tests
 * @param {typeof tokenService} [tokens] Replaced in tests
 */
export function createAuthController(service = authService, tokens = tokenService) {
    return {
        /** @type {import("express").RequestHandler} */
        async register(req, res) {
            res.status(201).json(await service.register(req.body));
        },

        /** @type {import("express").RequestHandler} */
        async login(req, res) {
            res.json(await service.login({ ...req.body, ip: req.ip }));
        },

        /** @type {import("express").RequestHandler} */
        async me(req, res) {
            res.json(await service.getProfile(req.user.sub));
        },

        // shortcut: no refresh cookie to delete or clear yet, add it with POST /auth/refresh
        /** @type {import("express").RequestHandler} */
        async logout(req, res) {
            await tokens.revoke(req.user);
            res.status(204).end();
        },
    };
}

export const authController = createAuthController();
