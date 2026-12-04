import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";

const { consistencies } = cassandra.types;

// Every write on users / users_by_email is a lightweight transaction, SERIAL (docs/bases/cassandra.md, "Écritures")
const LWT_OPTIONS = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };
const READ_OPTIONS = { prepare: true, consistency: consistencies.localQuorum };

const INSERT_USER =
    "INSERT INTO users (user_id, email, role, first_name, last_name, created_at) VALUES (?, ?, ?, ?, ?, ?) IF NOT EXISTS";
const INSERT_USER_BY_EMAIL =
    "INSERT INTO users_by_email (email, user_id, password_hash, role) VALUES (?, ?, ?, ?) IF NOT EXISTS";
const DELETE_USER = "DELETE FROM users WHERE user_id = ? IF EXISTS";
const SELECT_BY_EMAIL = "SELECT user_id, password_hash, role FROM users_by_email WHERE email = ?";
const SELECT_BY_ID = "SELECT user_id, email, role, first_name, last_name, created_at FROM users WHERE user_id = ?";

/**
 * Accounts in Cassandra: users (Q3, profile) and users_by_email (Q1 sign-up, Q2 login), see docs/bases/requetes.md.
 * @param {() => import("cassandra-driver").Client | undefined} getClient Read at call time
 */
export function createUserModel(getClient) {
    return {
        /**
         * Creates an account in the order of docs/bases/cassandra.md: users first, then the email row that points to it.
         * @param {{ email: string, passwordHash: string, role: string, firstName: string, lastName: string }} account
         *   The email is already normalized.
         * @returns {Promise<string | null>} The new user_id, or null when the email is taken
         */
        async create({ email, passwordHash, role, firstName, lastName }) {
            const client = getClient();
            const userId = cassandra.types.Uuid.random();
            await client.execute(INSERT_USER, [userId, email, role, firstName, lastName, new Date()], LWT_OPTIONS);

            let applied;
            try {
                const result = await client.execute(INSERT_USER_BY_EMAIL, [email, userId, passwordHash, role], LWT_OPTIONS);
                applied = result.wasApplied();
            } catch (err) {
                // Unknown outcome: the insert may have been applied. A SERIAL read settles it; if this read fails too,
                // the users row is kept on purpose (never delete it on a mere timeout).
                console.error(`users_by_email insert: ${err.message}, checking the outcome`);
                const result = await client.execute(SELECT_BY_EMAIL, [email], {
                    prepare: true,
                    consistency: consistencies.serial,
                });
                applied = result.first()?.user_id.equals(userId) ?? false;
            }

            if (applied) return userId.toString();
            await client.execute(DELETE_USER, [userId], LWT_OPTIONS);
            return null;
        },

        /**
         * Login read (Q2): one partition, everything the login needs.
         * @param {string} email Normalized email
         * @returns {Promise<{ userId: string, passwordHash: string, role: string } | null>}
         */
        async findCredentialsByEmail(email) {
            const row = (await getClient().execute(SELECT_BY_EMAIL, [email], READ_OPTIONS)).first();
            return row ? { userId: row.user_id.toString(), passwordHash: row.password_hash, role: row.role } : null;
        },

        /**
         * Profile read (Q3). Never returns the password: users does not hold it.
         * @param {string} userId
         * @returns {Promise<{ id: string, email: string, role: string, firstName: string, lastName: string } | null>}
         */
        async findById(userId) {
            const row = (await getClient().execute(SELECT_BY_ID, [userId], READ_OPTIONS)).first();
            if (!row) return null;
            return {
                id: row.user_id.toString(),
                email: row.email,
                role: row.role,
                firstName: row.first_name,
                lastName: row.last_name,
            };
        },
    };
}

export const userModel = createUserModel(() => cassandraClient);
