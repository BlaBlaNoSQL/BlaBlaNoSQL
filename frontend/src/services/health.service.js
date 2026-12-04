import { request } from "./apiClient.js";

const SERVICE_UP = "up";

/**
 * @typedef {object} ServiceHealth
 * @property {string} name Key sent by the API, e.g. "cassandra"
 * @property {boolean} isUp
 */

/**
 * @typedef {object} HealthReport
 * @property {ServiceHealth[] | null} services State of each database, or null when the API does not detail it
 */

/**
 * Reads the body of `GET /health`.
 *
 * The route is not described in docs/api/api-rest.md yet. Until the API team settles its format,
 * this is the only place that knows it, and the shape read here is a proposal:
 * `{ "status": "ok", "services": { "cassandra": "up", "redis": "up", "mongodb": "down" } }`.
 * Any other body is accepted: the API is then reported as reachable, without the detail of the databases.
 * @param {unknown} body
 * @returns {HealthReport}
 */
export function toHealthReport(body) {
    const services = body?.services;
    if (services === null || typeof services !== "object" || Array.isArray(services)) {
        return { services: null };
    }
    return {
        services: Object.entries(services).map(([name, state]) => ({ name, isUp: state === SERVICE_UP })),
    };
}

/**
 * Asks the API for its state and the state of its databases.
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<HealthReport>}
 */
export async function getHealth({ signal } = {}) {
    return toHealthReport(await request("/health", { signal }));
}
