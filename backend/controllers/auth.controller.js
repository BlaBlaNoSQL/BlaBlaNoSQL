import { authService } from "../services/auth.service.js";

/**
 * HTTP side of the authentication routes; the body is already validated and whitelisted.
 * @param {typeof authService} [service] Replaced in tests
 */
export function createAuthController(service = authService) {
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
    };
}

export const authController = createAuthController();
