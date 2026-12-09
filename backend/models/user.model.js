import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { AppError } from "../utils/AppError.js";
import { isUuid } from "../utils/isUuid.js";

const { consistencies, responseErrorCodes, Uuid } = cassandra.types;

/** Plain reads and the commit of lightweight transactions (docs/bases/cassandra.md, "Cohérence"). */
const READ = { prepare: true, consistency: consistencies.localQuorum };
/** Lightweight transactions: SERIAL, not LOCAL_SERIAL, so that an email stays unique across datacenters. */
const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };
/** Read that settles a lightweight transaction left in doubt by a timeout. */
const SERIAL_READ = { prepare: true, consistency: consistencies.serial };

const SELECT_BY_EMAIL = "SELECT user_id, email, password_hash, role, status FROM users_by_email WHERE email = ?";
const SELECT_BY_ID = "SELECT user_id, email, first_name, last_name, role, created_at FROM users WHERE user_id = ?";
const SELECT_OWNER_OF_EMAIL = "SELECT user_id FROM users_by_email WHERE email = ?";
const INSERT_USER =
    "INSERT INTO users (user_id, email, role, first_name, last_name, created_at) VALUES (?, ?, ?, ?, ?, ?) IF NOT EXISTS";
const INSERT_USER_BY_EMAIL =
    "INSERT INTO users_by_email (email, user_id, password_hash, role, status) VALUES (?, ?, ?, ?, 'active') IF NOT EXISTS";
const DELETE_USER = "DELETE FROM users WHERE user_id = ? IF EXISTS";

/** Login row: the only place where the password hash leaves the model. */
function toLogin(row) {
    return {
        userId: row.user_id.toString(),
        email: row.email,
        passwordHash: row.password_hash,
        role: row.role,
        status: row.status,
    };
}

/** Profile row (GET /auth/me): no password hash, no status (it lives in users_by_email, read at login). */
function toProfile(row) {
    return {
        userId: row.user_id.toString(),
        email: row.email,
        firstName: row.first_name,
        lastName: row.last_name,
        role: row.role,
        createdAt: row.created_at,
    };
}

/** A write timeout or a client timeout leaves a lightweight transaction in doubt: it may have been applied. */
function isUnknownOutcome(err) {
    return (
        err instanceof cassandra.errors.OperationTimedOutError ||
        (err instanceof cassandra.errors.ResponseError && err.code === responseErrorCodes.writeTimeout)
    );
}

/**
 * Accounts in Cassandra: tables users (by id) and users_by_email (login), docs/bases/cassandra.md.
 * Every write is a lightweight transaction; Cassandra errors propagate unchanged (the service turns them into 503).
 * Every user id must be a uuid (utils/isUuid.js): **each caller must check that before calling**. Anything else is a bug,
 * reported by a plain Error before any read or write, so that it ends as a logged 500 (never a 404, 409 or 503).
 * @param {() => import("cassandra-driver").Client | undefined} getClient Read at call time
 */
export function createUserModel(getClient) {
    const execute = (query, params, options) => getClient().execute(query, params, options);

    /** Who owns the email once every pending transaction on it is settled (SERIAL read), or null. */
    async function ownerOfEmail(email) {
        const row = (await execute(SELECT_OWNER_OF_EMAIL, [email], SERIAL_READ)).first();
        return row ? row.user_id.toString() : null;
    }

    /** Removes the users row of a registration that did not go through; a leftover row is unreachable, so only logged. */
    async function forgetUser(userId) {
        try {
            await execute(DELETE_USER, [Uuid.fromString(userId)], LWT);
        } catch (err) {
            // Deliberate exception to backend/AGENTS.md §3 (log and propagate): the caller already throws the
            // registration's own error (409 or the timeout), which must not be replaced by this cleanup failure.
            console.error(`Cassandra: users row ${userId} left after a failed registration: ${err.message}`);
        }
    }

    return {
        /**
         * Login (docs/bases/requetes.md Q2): one read of users_by_email.
         * @param {string} email Already normalized (trimmed, lowercase)
         * @returns {Promise<{ userId: string, email: string, passwordHash: string, role: string, status: string } | null>}
         */
        async findByEmail(email) {
            const row = (await execute(SELECT_BY_EMAIL, [email], READ)).first();
            return row ? toLogin(row) : null;
        },

        /**
         * Profile (docs/bases/requetes.md Q3): one read of users.
         * @param {string} userId A uuid. Every caller must check the format with isUuid before calling:
         *   - an id from a request: answer 400 in a validation middleware (backend/AGENTS.md §4). No such middleware
         *     exists yet: the first route that takes a user id in its URL must add it;
         *   - the sub of a token: tokenService.verify only checks today that it is a string (it is a uuid when the
         *     API signed it), so a malformed sub reaches this method and ends as a 500.
         * @returns {Promise<{ userId: string, email: string, firstName: string, lastName: string, role: string, createdAt: Date } | null>}
         *   null only for a well-formed id that names no account
         * @throws {Error} when userId is not a uuid, without reading Cassandra: left untyped, like the ones of createUser,
         *   so that the bug ends as a logged 500 and never looks like a deleted account (404)
         */
        async findById(userId) {
            if (!isUuid(userId)) throw new Error("findById expects a uuid");
            const row = (await execute(SELECT_BY_ID, [Uuid.fromString(userId)], READ)).first();
            return row ? toProfile(row) : null;
        },

        /**
         * Registration (docs/bases/requetes.md Q1): users first, then users_by_email, both IF NOT EXISTS
         * (docs/bases/cassandra.md, "Écritures").
         * The account is created active.
         * @param {{ userId: string, email: string, passwordHash: string, role: string, firstName: string, lastName: string }} user
         *   userId generated by the service, email already normalized, passwordHash already hashed
         * @throws {AppError} 409 EMAIL_TAKEN when the email belongs to another account
         * @throws {Error} when userId is not a uuid (checked before any write), or when a users row already has this
         *   userId (a random uuid never collides): bugs in the caller, left untyped so that they end as a logged 500,
         *   never as a 409 or a 503
         */
        async createUser({ userId, email, passwordHash, role, firstName, lastName }) {
            if (!isUuid(userId)) throw new Error("createUser expects a uuid");
            const id = Uuid.fromString(userId);

            const user = await execute(INSERT_USER, [id, email, role, firstName, lastName, new Date()], LWT);
            // A plain Error on purpose: a bug, not a client error, so errorHandler logs it and answers a generic 500
            if (!user.wasApplied()) throw new Error(`users row ${userId} already exists`);

            let emailTaken;
            try {
                emailTaken = !(await execute(INSERT_USER_BY_EMAIL, [email, id, passwordHash, role], LWT)).wasApplied();
            } catch (err) {
                if (!isUnknownOutcome(err)) throw err;
                // Never delete users on a timeout alone: read back who owns the email first
                const owner = await ownerOfEmail(email);
                if (owner === id.toString()) return;
                if (owner === null) {
                    await forgetUser(userId);
                    throw err;
                }
                emailTaken = true;
            }

            if (emailTaken) {
                await forgetUser(userId);
                throw AppError.conflict("Email already used", "EMAIL_TAKEN");
            }
        },
    };
}

export const userModel = createUserModel(() => cassandraClient);
