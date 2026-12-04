import { positionStreamService } from "../services/positionStream.service.js";

/** A comment line this often keeps proxies from closing a quiet stream (many cut idle connections after 30 to 60 s). */
export const HEARTBEAT_MS = 25_000;

/** Delay the browser waits before reconnecting on its own after a lost connection. */
export const RETRY_MS = 5_000;

const SSE_HEADERS = {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    // nginx would otherwise buffer the stream and deliver positions in bursts
    "X-Accel-Buffering": "no",
};

/**
 * Server-Sent Events stream of a trip's live positions (Q22).
 * The rights (participant of the trip) are checked by the middlewares of the route, before this controller.
 * @param {{ follow: typeof positionStreamService.follow }} [service]
 * @param {number} [heartbeatMs] Replaced in tests
 */
export function createPositionStreamController(service = positionStreamService, heartbeatMs = HEARTBEAT_MS) {
    return {
        /** @type {import("express").RequestHandler} */
        async stream(req, res) {
            let closed = false;
            let release = async () => {};
            // Registered first: the client may leave while the subscription is still being set up.
            // release() never rejects (unsubscribe logs its errors), hence no await in the event handler.
            res.on("close", () => {
                closed = true;
                void release();
            });

            // Fails before any header is sent, so errorHandler can still answer 503
            const stop = await service.follow(req.params.id, (position) => {
                if (!closed) res.write(`event: position\ndata: ${JSON.stringify(position)}\n\n`);
            });
            if (closed) return unsubscribe(stop, req.params.id);

            res.writeHead(200, SSE_HEADERS);
            res.write(`retry: ${RETRY_MS}\n\n`);
            const heartbeat = setInterval(() => res.write(": ping\n\n"), heartbeatMs);
            release = async () => {
                clearInterval(heartbeat);
                return unsubscribe(stop, req.params.id);
            };
        },
    };
}

export const positionStreamController = createPositionStreamController();

/** The client is already gone: a failed unsubscribe can only be logged. */
async function unsubscribe(stop, tripId) {
    try {
        await stop();
    } catch (err) {
        console.error(`position stream: cannot stop following trip ${tripId} (${err.message})`);
    }
}
