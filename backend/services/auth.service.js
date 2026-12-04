import { createHmac } from "node:crypto";
import bcrypt from "bcryptjs";
import { requireEnv } from "../config/env.js";
import { loginAttemptModel } from "../models/loginAttempt.model.js";
import { userModel } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { withRedis } from "../utils/withRedis.js";
import { tokenService } from "./token.service.js";

export const BCRYPT_COST = 12;
/** Failed logins allowed per IP and per email in the window of loginAttempt.model.js (docs/securite/jwt.md). */
export const MAX_LOGIN_ATTEMPTS = 10;

// Compared against when the email is unknown, so that both 401 take the same time and do not reveal the accounts
const DUMMY_HASH = bcrypt.hashSync("dummy password, never matches", BCRYPT_COST);

const INVALID_CREDENTIALS = "Invalid email or password";

/** @param {string} email */
export const normalizeEmail = (email) => email.trim().toLowerCase();

/**
 * Sign-up, login and profile (docs/api/api-rest.md, "Authentification").
 * @param {{ users?: typeof userModel, attempts?: typeof loginAttemptModel, tokens?: typeof tokenService,
 *   hashSecret?: () => string }} [deps] Replaced in tests
 */
export function createAuthService({
    users = userModel,
    attempts = loginAttemptModel,
    tokens = tokenService,
    hashSecret = () => requireEnv("LOGIN_EMAIL_HMAC_SECRET"),
} = {}) {
    return {
        /**
         * @param {{ email: string, password: string, firstName: string, lastName: string, role: string }} account
         *   Already validated
         * @returns {Promise<{ id: string, email: string, role: string, firstName: string, lastName: string }>}
         * @throws {AppError} 409 when the email is already used
         */
        async register({ email, password, firstName, lastName, role }) {
            const normalized = normalizeEmail(email);
            const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
            const names = { firstName: firstName.trim(), lastName: lastName.trim() };
            const id = await users.create({ email: normalized, passwordHash, role, ...names });
            if (!id) throw AppError.conflict("Email already used", "EMAIL_TAKEN");
            return { id, email: normalized, role, ...names };
        },

        /**
         * Counts the attempt before reading the account, whether the email exists or not (docs/securite/jwt.md).
         * @param {{ email: string, password: string, ip: string }} credentials
         * @returns {Promise<{ accessToken: string }>}
         * @throws {AppError} 401 wrong credentials, 429 too many attempts, 503 Redis down
         */
        async login({ email, password, ip }) {
            const normalized = normalizeEmail(email);
            const emailHmac = createHmac("sha256", hashSecret()).update(normalized).digest("hex");
            const counts = await withRedis(() => attempts.register(ip, emailHmac));
            if (counts.ip > MAX_LOGIN_ATTEMPTS || counts.email > MAX_LOGIN_ATTEMPTS) {
                throw AppError.tooManyRequests("Too many login attempts, try again later");
            }

            const account = await users.findCredentialsByEmail(normalized);
            const matches = await bcrypt.compare(password, account?.passwordHash ?? DUMMY_HASH);
            if (!account || !matches) throw AppError.unauthorized(INVALID_CREDENTIALS);

            await withRedis(() => attempts.resetEmail(emailHmac));
            return { accessToken: tokens.sign({ userId: account.userId, role: account.role }) };
        },

        /**
         * @param {string} userId `sub` of the verified token
         * @returns {Promise<{ id: string, email: string, role: string, firstName: string, lastName: string }>}
         * @throws {AppError} 404 when the account no longer exists
         */
        async getProfile(userId) {
            const user = await users.findById(userId);
            if (!user) throw AppError.notFound("User not found", "USER_NOT_FOUND");
            return user;
        },
    };
}

export const authService = createAuthService();
