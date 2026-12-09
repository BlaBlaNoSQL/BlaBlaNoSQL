/**
 * Reader of a Server-Sent Events stream (text/event-stream), as the browser's EventSource reads it, but over `fetch`:
 * EventSource cannot send the `Authorization` header (docs/api/api-rest.md, "Positions").
 * Format: https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
 */

/**
 * @typedef {object} SseEvent
 * @property {string} event Name of the event, "message" when the stream does not give one
 * @property {string} data Its data, lines joined by "\n"
 */

/**
 * Reads the stream until it ends (or until its request is aborted, which rejects), and hands over each event as soon as
 * it is complete.
 * Comment lines (": ping") keep the connection open and are skipped.
 * @param {ReadableStream<Uint8Array>} body Body of the answer
 * @param {object} handlers
 * @param {(event: SseEvent) => void} handlers.onEvent
 * @param {(delayMs: number) => void} [handlers.onRetry] The stream asks for another delay before reconnecting
 * @returns {Promise<void>} Resolved when the API closes the stream
 */
export async function readEventStream(body, { onEvent, onRetry }) {
    const reader = body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let event = { name: "", data: [] };

    const dispatch = () => {
        if (event.data.length > 0) onEvent({ event: event.name || "message", data: event.data.join("\n") });
        event = { name: "", data: [] };
    };

    const readLine = (line) => {
        if (line === "") return dispatch();
        if (line.startsWith(":")) return;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        // One space after the colon is part of the syntax, not of the value
        const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") event.name = value;
        else if (field === "data") event.data.push(value);
        else if (field === "retry" && /^\d+$/.test(value)) onRetry?.(Number(value));
    };

    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            // "\n" or "\r\n" (a lone "\r", allowed by the format, is not sent by Express)
            const lines = buffer.split(/\r?\n/);
            // The last piece may be a line cut in two: it waits for the next chunk
            buffer = lines.pop();
            lines.forEach(readLine);
        }
    } finally {
        reader.releaseLock();
    }
}
