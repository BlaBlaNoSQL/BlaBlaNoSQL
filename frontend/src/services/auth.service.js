import { ApiError, request } from "./apiClient.js";

/**
 * Calls of the authentication routes of docs/api/api-rest.md: `POST /auth/login`, `POST /auth/register`,
 * `GET /auth/me` and `POST /auth/logout`. This file is the only one that knows the shape of their bodies.
 *
 * The contract does not describe those bodies yet, so what is read and sent here is a PROPOSAL, to be confirmed
 * by the API team:
 * - login:    sent `{ email, password }`, read `{ accessToken }` (the JWT, docs/securite/jwt.md);
 * - register: sent `{ firstName, lastName, email, password, role }` (`role`: "passager" or "conducteur"),
 *             the answer is not read: the person is then logged in with the same credentials;
 * - me:       read `{ id, firstName, lastName, email, role }`;
 * - logout:   no body, answer 204.
 * The access token only lives in memory (AuthProvider), the refresh cookie is handled by the browser
 * (`credentials: "include"`, docs/securite/jwt.md). Nothing is stored in localStorage.
 *
 * With `VITE_USE_MOCK_AUTH=true` in development (never in a production build), the calls are answered by a fake service (auth.mock.js) instead of the API.
 */

/**
 * @typedef {"passager" | "conducteur" | "admin"} Role
 */

/**
 * @typedef {object} User
 * @property {string} id
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} email
 * @property {Role} role
 */

// `import.meta.env.DEV` is false in a production build: the mock is then never reached, nor bundled
const USE_MOCK = import.meta.env.DEV && import.meta.env.VITE_USE_MOCK_AUTH === "true";

/**
 * @returns {Promise<typeof import("./auth.mock.js")>} The fake service. Imported only when asked for,
 * so that it is left out of the bundle when VITE_USE_MOCK_AUTH is not "true".
 */
function loadMock() {
    return import("./auth.mock.js");
}

/**
 * @param {string} token
 * @returns {{ Authorization: string }}
 */
function bearer(token) {
    return { Authorization: `Bearer ${token}` };
}

/**
 * Checks the shape of the user sent by `GET /auth/me`, so that an unexpected answer fails here
 * rather than as a blank screen.
 * @param {unknown} body
 * @returns {User}
 * @throws {ApiError} with the code "INVALID_RESPONSE" when a field is missing
 */
export function toUser(body) {
    const { id, firstName, lastName, email, role } = body ?? {};
    const fields = [id, firstName, lastName, email, role];
    if (!fields.every((field) => typeof field === "string" && field !== "")) {
        throw new ApiError(
            "INVALID_RESPONSE",
            "GET /auth/me did not answer with id, firstName, lastName, email and role",
        );
    }
    return { id, firstName, lastName, email, role };
}

/**
 * Logs a person in.
 * @param {{ email: string, password: string }} credentials
 * @returns {Promise<string>} The access token (JWT)
 * @throws {ApiError} 401 for wrong credentials, 429 after too many attempts
 */
export async function login({ email, password }) {
    if (USE_MOCK) return (await loadMock()).login({ email, password });

    const body = await request("/auth/login", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
    });
    if (typeof body?.accessToken !== "string" || body.accessToken === "") {
        throw new ApiError("INVALID_RESPONSE", "POST /auth/login did not answer with an accessToken");
    }
    return body.accessToken;
}

/**
 * Creates an account. It does not log the person in.
 * @param {{ firstName: string, lastName: string, email: string, password: string, role: "passager" | "conducteur" }} account
 * @returns {Promise<void>}
 * @throws {ApiError} 400 for invalid data, 409 when the e-mail address is already used
 */
export async function register({ firstName, lastName, email, password, role }) {
    if (USE_MOCK) return (await loadMock()).register({ firstName, lastName, email, password, role });

    await request("/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstName, lastName, email, password, role }),
    });
}

/**
 * Reads the profile of the person the token belongs to.
 * @param {string} token Access token
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<User>}
 * @throws {ApiError} 401 when the token is missing, expired or revoked
 */
export async function getMe(token, { signal } = {}) {
    if (USE_MOCK) return (await loadMock()).getMe(token);

    return toUser(await request("/auth/me", { signal, headers: bearer(token) }));
}

/**
 * Closes the session on the API side (the token is revoked, the refresh cookie is cleared).
 * @param {string} token Access token
 * @returns {Promise<void>}
 */
export async function logout(token) {
    if (USE_MOCK) return (await loadMock()).logout(token);

    await request("/auth/logout", { method: "POST", credentials: "include", headers: bearer(token) });
}
