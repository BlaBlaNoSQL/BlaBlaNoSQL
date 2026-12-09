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
 * Opens a response that stays open (Server-Sent Events) and returns it once the API has answered, so that its body
 * can be read as it arrives. The delay of 8 s only applies until the answer starts: the stream itself has no time limit.
 * @param {string} path Path after the API prefix
 * @param {{ signal: AbortSignal, headers?: Record<string, string> }} options Abort `signal` to close the stream
 * @returns {Promise<Response>} An answer whose status is 2xx, with its body still to read
 * @throws {ApiError} when the API cannot be reached or answers with an error; `INVALID_RESPONSE` when its answer is
 *   not `text/event-stream`
 */
export async function openStream(path, { signal, headers }) {
    const apiUrl = import.meta.env.VITE_API_URL;
    if (!apiUrl) {
        throw new ApiError("API_URL_MISSING", "VITE_API_URL is not set");
    }

    // Aborted by the caller (then the stream closes) or by the delay, which stops once the answer has started: a timer
    // cleared then, not AbortSignal.timeout(). AbortSignal.any() adds no listener on the caller's signal.
    const late = new AbortController();
    let isLate = false;
    const timer = setTimeout(() => {
        isLate = true;
        late.abort();
    }, REQUEST_TIMEOUT_MS);
    let response;
    try {
        response = await fetch(`${apiUrl}${path}`, {
            headers: { Accept: "text/event-stream", ...headers },
            signal: AbortSignal.any([signal, late.signal]),
        });
    } catch (error) {
        if (signal.aborted) throw error;
        if (isLate) {
            throw new ApiError("TIMEOUT", `No answer from the API after ${REQUEST_TIMEOUT_MS} ms`);
        }
        throw new ApiError("NETWORK_ERROR", "The API could not be reached");
    } finally {
        clearTimeout(timer);
    }

    if (!response.ok) {
        const body = await readJson(response);
        throw new ApiError(
            body?.error?.code ?? "HTTP_ERROR",
            body?.error?.message ?? `The API answered ${response.status}`,
            response.status,
        );
    }
    if (!response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
        await response.body?.cancel();
        throw new ApiError("INVALID_RESPONSE", "The API did not answer with a stream", response.status);
    }
    return response;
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
