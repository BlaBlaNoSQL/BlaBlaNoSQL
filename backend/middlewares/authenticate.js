import { tokenService } from "../services/token.service.js";
import { AppError } from "../utils/AppError.js";

/**
 * Builds the middleware that requires `Authorization: Bearer <token>` and sets `req.user` ({ sub, role, jti, exp }).
 * @param {{ verify(token: string): Promise<{ sub: string, role: string, jti: string, exp: number }> }} [tokens] Replaced in tests
 * @returns {import("express").RequestHandler}
 */
export function createAuthenticate(tokens = tokenService) {
    return async (req, res, next) => {
        const [scheme, token] = req.get("authorization")?.split(" ") ?? [];
        if (scheme !== "Bearer" || !token) throw AppError.unauthorized();
        req.user = await tokens.verify(token);
        next();
    };
}

export const authenticate = createAuthenticate();
