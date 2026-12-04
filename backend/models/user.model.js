import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { AppError } from "../utils/AppError.js";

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
         * Login (Q1): one read of users_by_email.
         * @param {string} email Already normalized (trimmed, lowercase)
         * @returns {Promise<{ userId: string, email: string, passwordHash: string, role: string, status: string } | null>}
         */
        async findByEmail(email) {
            const row = (await execute(SELECT_BY_EMAIL, [email], READ)).first();
            return row ? toLogin(row) : null;
        },

        /**
         * Profile (Q2): one read of users.
         * @param {string} userId
         * @returns {Promise<{ userId: string, email: string, firstName: string, lastName: string, role: string, createdAt: Date } | null>}
         */
        async findById(userId) {
            const row = (await execute(SELECT_BY_ID, [Uuid.fromString(userId)], READ)).first();
            return row ? toProfile(row) : null;
        },

        /**
         * Registration: users first, then users_by_email, both IF NOT EXISTS (docs/bases/cassandra.md, "Écritures").
         * The account is created active.
         * @param {{ userId: string, email: string, passwordHash: string, role: string, firstName: string, lastName: string }} user
         *   userId generated by the service, email already normalized, passwordHash already hashed
         * @throws {AppError} 409 EMAIL_TAKEN when the email belongs to another account
         */
        async createUser({ userId, email, passwordHash, role, firstName, lastName }) {
            const id = Uuid.fromString(userId);

            const user = await execute(INSERT_USER, [id, email, role, firstName, lastName, new Date()], LWT);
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
