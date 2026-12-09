import { createHmac, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { requireEnv } from "../config/env.js";
import { loginAttemptModel } from "../models/loginAttempt.model.js";
import { userModel } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { withCassandra } from "../utils/withCassandra.js";
import { withRedis } from "../utils/withRedis.js";
import { sessionService } from "./session.service.js";

export const BCRYPT_COST = 12;
/** Failed logins allowed per IP and per email in the window of loginAttempt.model.js (docs/securite/jwt.md). */
export const MAX_LOGIN_ATTEMPTS = 10;

// Compared against when the email is unknown, so that both 401 take the same time and do not reveal the accounts
const DUMMY_HASH = bcrypt.hashSync("dummy password, never matches", BCRYPT_COST);

const INVALID_CREDENTIALS = "Invalid email or password";

/** @param {string} email */
export const normalizeEmail = (email) => email.trim().toLowerCase();

/** Profile sent by the API (docs/api/api-rest.md): `id`, not the model's `userId`; no status, no creation date. */
const toProfile = ({ userId, email, role, firstName, lastName }) => ({ id: userId, email, role, firstName, lastName });

/**
 * Sign-up, login and profile (docs/api/api-rest.md, "Authentification").
 * @param {{ users?: typeof userModel, attempts?: typeof loginAttemptModel, sessions?: typeof sessionService,
 *   hashSecret?: () => string }} [deps] Replaced in tests
 */
export function createAuthService({
    users = userModel,
    attempts = loginAttemptModel,
    sessions = sessionService,
    hashSecret = () => requireEnv("LOGIN_EMAIL_HMAC_SECRET"),
} = {}) {
    return {
        /**
         * @param {{ email: string, password: string, firstName: string, lastName: string, role: string }} account
         *   Already validated
         * @returns {Promise<{ id: string, email: string, role: string, firstName: string, lastName: string }>}
         * @throws {AppError} 409 EMAIL_TAKEN when the email is already used (raised by the model)
         */
        async register({ email, password, firstName, lastName, role }) {
            const user = {
                userId: randomUUID(),
                email: normalizeEmail(email),
                role,
                firstName: firstName.trim(),
                lastName: lastName.trim(),
            };
            const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
            await withCassandra(() => users.createUser({ ...user, passwordHash }));
            return toProfile(user);
        },

        /**
         * Counts the attempt before reading the account, whether the email exists or not (docs/securite/jwt.md).
         * @param {{ email: string, password: string, ip: string }} credentials
         * @returns {Promise<{ accessToken: string, refreshToken: string }>}
         * @throws {AppError} 401 wrong credentials, 403 banned account, 429 too many attempts, 503 Redis down
         */
        async login({ email, password, ip }) {
            const normalized = normalizeEmail(email);
            const emailHmac = createHmac("sha256", hashSecret()).update(normalized).digest("hex");
            const counts = await withRedis(() => attempts.register(ip, emailHmac));
            if (counts.ip > MAX_LOGIN_ATTEMPTS || counts.email > MAX_LOGIN_ATTEMPTS) {
                throw AppError.tooManyRequests("Too many login attempts, try again later");
            }

            const account = await withCassandra(() => users.findByEmail(normalized));
            const matches = await bcrypt.compare(password, account?.passwordHash ?? DUMMY_HASH);
            if (!account || !matches) throw AppError.unauthorized(INVALID_CREDENTIALS);
            // Checked after the password only: a wrong password on a banned account stays a plain 401
            if (account.status !== "active") throw AppError.forbidden("Account disabled");

            await withRedis(() => attempts.resetEmail(emailHmac));
            return sessions.open({ userId: account.userId, role: account.role });
        },

        /**
         * @param {string} userId `sub` of the verified token
         * @returns {Promise<{ id: string, email: string, role: string, firstName: string, lastName: string }>}
         * @throws {AppError} 404 when the account no longer exists
         */
        async getProfile(userId) {
            const user = await withCassandra(() => users.findById(userId));
            if (!user) throw AppError.notFound("User not found", "USER_NOT_FOUND");
            return toProfile(user);
        },
    };
}

export const authService = createAuthService();
