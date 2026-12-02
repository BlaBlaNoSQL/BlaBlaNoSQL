/** How long a request may take before it is given up, in milliseconds. */
const REQUEST_TIMEOUT_MS = 8000;

/**
 * Error raised by every call to the API. `code` is machine-readable: either the `error.code`
 * sent by the API (docs/api/api-rest.md, "Conventions") or one of the codes below.
 * The message is meant for developers; screens choose their own French wording from `code`.
 */
export class ApiError extends Error {
    /**
     * @param {string} code "API_URL_MISSING", "NETWORK_ERROR", "TIMEOUT", "HTTP_ERROR" or a code sent by the API
     * @param {string} message
     * @param {number | null} [status] HTTP status, when the API answered
     */
    constructor(code, message, status = null) {
        super(message);
        this.name = "ApiError";
        this.code = code;
        this.status = status;
    }
}

/**
 * Sends a request to the API and returns the parsed JSON body.
 * The only place of the application that talks HTTP: the Authorization header will be added here.
 * @param {string} path Path after the API prefix, e.g. "/health"
 * @param {RequestInit} [options] fetch options; pass `signal` to cancel the request
 * @returns {Promise<unknown>}
 * @throws {ApiError} when the API cannot be reached or answers with an error
 */
export async function request(path, { signal, headers, ...options } = {}) {
    const apiUrl = import.meta.env.VITE_API_URL;
    if (!apiUrl) {
        throw new ApiError("API_URL_MISSING", "VITE_API_URL is not set");
    }

    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let response;
    try {
        response = await fetch(`${apiUrl}${path}`, {
            ...options,
            headers: { Accept: "application/json", ...headers },
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
    } catch (error) {
        // The caller cancelled the request itself: not an API failure
        if (signal?.aborted) throw error;
        if (error.name === "TimeoutError") {
            throw new ApiError("TIMEOUT", `No answer from the API after ${REQUEST_TIMEOUT_MS} ms`);
        }
        throw new ApiError("NETWORK_ERROR", "The API could not be reached");
    }

    const body = await readJson(response);
    if (!response.ok) {
        throw new ApiError(
            body?.error?.code ?? "HTTP_ERROR",
            body?.error?.message ?? `The API answered ${response.status}`,
            response.status,
        );
    }
    return body;
}

/**
 * @param {Response} response
 * @returns {Promise<any>} The JSON body, or null when there is none or it is not JSON
 */
async function readJson(response) {
    const text = await response.text();
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}
