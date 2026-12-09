import { ApiError } from "./apiClient.js";

/**
 * Helpers shared by the services that read the bodies of the API (trips, reviews, positions): an unexpected answer
 * fails in the service, with an "INVALID_RESPONSE" ApiError, rather than as a blank screen.
 */

/**
 * The trips, bookings, reviews and positions are answered by fake services (trips.mock.js and its neighbours) when
 * VITE_USE_MOCK_TRIPS=true, in development only. `import.meta.env.DEV` is false in a production build: the mocks are
 * then never reached, nor bundled.
 */
export const USE_MOCK_TRIPS = import.meta.env.DEV && import.meta.env.VITE_USE_MOCK_TRIPS === "true";

/** @param {string} token @returns {{ Authorization: string }} */
export function bearer(token) {
    return { Authorization: `Bearer ${token}` };
}

/** @param {unknown} value @returns {boolean} */
export const isText = (value) => typeof value === "string" && value !== "";

/** @param {unknown} value @returns {boolean} */
export const isCount = (value) => Number.isInteger(value) && value >= 0;

/** @param {unknown} value @returns {boolean} A date the browser can read */
export const isDate = (value) => isText(value) && !Number.isNaN(Date.parse(value));

/** @param {string} what @returns {ApiError} */
export const invalid = (what) => new ApiError("INVALID_RESPONSE", `The API answered with ${what} that misses a field`);

/**
 * shortcut: first page only, as long as the pagination of the contract is not settled; read the next pages then.
 * @param {any} body
 * @returns {any[]}
 */
export function readItems(body) {
    if (!Array.isArray(body?.items)) throw new ApiError("INVALID_RESPONSE", 'The API answered without an "items" list');
    return body.items;
}
