import { ApiError } from "./apiClient.js";

/**
 * FAKE authentication service, used instead of the API when VITE_USE_MOCK_AUTH=true (see auth.service.js).
 * It answers with the same shapes and the same errors as the proposal documented there. Accounts live in memory
 * only: a page reload forgets the accounts created here. Never meant for production.
 */

const DELAY_MS = 400;

/** Password of the demo accounts, always available in mock mode. It is fake and only exists here. */
const DEMO_PASSWORD = "motdepasse";

/** @type {Map<string, { password: string, user: import("./auth.service.js").User }>} Accounts by e-mail */
const accounts = new Map([
    [
        "camille.martin@exemple.fr",
        {
            password: DEMO_PASSWORD,
            user: {
                id: "mock-1",
                firstName: "Camille",
                lastName: "Martin",
                email: "camille.martin@exemple.fr",
                role: "passager",
            },
        },
    ],
    [
        // Driver of demo trips in trips.mock.js (same id), to try publishing and seeing one's passengers
        "thomas.renard@exemple.fr",
        {
            password: DEMO_PASSWORD,
            user: {
                id: "mock-driver-1",
                firstName: "Thomas",
                lastName: "Renard",
                email: "thomas.renard@exemple.fr",
                role: "conducteur",
            },
        },
    ],
]);

const TOKEN_PREFIX = "mock-token:";

/** Same normalisation as the API (docs/bases/cassandra.md): trim, then lower case. */
const normalizeEmail = (email) => email.trim().toLowerCase();

const wait = () => new Promise((resolve) => setTimeout(resolve, DELAY_MS));

/**
 * @param {{ email: string, password: string }} credentials
 * @returns {Promise<string>}
 */
export async function login({ email, password }) {
    await wait();
    const account = accounts.get(normalizeEmail(email));
    if (!account || account.password !== password) {
        throw new ApiError("UNAUTHORIZED", "Wrong e-mail or password", 401);
    }
    return `${TOKEN_PREFIX}${account.user.email}`;
}

/**
 * @param {{ firstName: string, lastName: string, email: string, password: string, role: string }} account
 * @returns {Promise<void>}
 */
export async function register({ firstName, lastName, email, password, role }) {
    await wait();
    const key = normalizeEmail(email);
    if (accounts.has(key)) {
        throw new ApiError("CONFLICT", "This e-mail address is already used", 409);
    }
    accounts.set(key, {
        password,
        user: { id: `mock-${accounts.size + 1}`, firstName, lastName, email: key, role },
    });
}

/**
 * @param {string} token
 * @returns {Promise<import("./auth.service.js").User>}
 */
export async function getMe(token) {
    await wait();
    const account = token.startsWith(TOKEN_PREFIX) ? accounts.get(token.slice(TOKEN_PREFIX.length)) : undefined;
    if (!account) {
        throw new ApiError("UNAUTHORIZED", "Unknown token", 401);
    }
    return account.user;
}

/** @returns {Promise<void>} */
export async function logout() {
    await wait();
}
