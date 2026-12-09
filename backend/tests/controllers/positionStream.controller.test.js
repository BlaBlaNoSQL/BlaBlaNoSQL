import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
    createPositionStreamController,
    HEARTBEAT_MS,
    positionStreamController,
    RETRY_MS,
} from "../../controllers/positionStream.controller.js";
import { AppError } from "../../utils/AppError.js";

const position = { lat: 45.8336, lon: 1.2611, speed: 87, ts: "2026-12-18T17:42:05Z", progress: 0.37 };
const req = { params: { id: "42" } };

/** Fake response: records the status, headers and chunks written. */
function fakeResponse() {
    const res = new EventEmitter();
    res.chunks = [];
    res.writeHead = mock.fn((status, headers) => {
        res.statusCode = status;
        res.headers = headers;
    });
    res.write = mock.fn((chunk) => res.chunks.push(chunk));
    return res;
}

/** Fake service: keeps the follower so that a test can push positions, and lets a test hold the subscription. */
function fakeService({ waitFor } = {}) {
    const stop = mock.fn(async () => {});
    const service = {
        onPosition: undefined,
        stop,
        follow: mock.fn(async (tripId, onPosition) => {
            service.onPosition = onPosition;
            await waitFor;
            return stop;
        }),
    };
    return service;
}

describe("positionStreamController", () => {
    describe("stream", () => {
        beforeEach(() => mock.timers.enable({ apis: ["setInterval"] }));
        afterEach(() => mock.reset());

        it("opens an event stream on the trip of the URL", async () => {
            const service = fakeService();
            const res = fakeResponse();

            await createPositionStreamController(service).stream(req, res);

            assert.equal(service.follow.mock.calls[0].arguments[0], "42");
            assert.equal(res.statusCode, 200);
            assert.match(res.headers["Content-Type"], /^text\/event-stream/);
            assert.equal(res.headers["Cache-Control"], "no-cache, no-transform");
            assert.equal(res.headers["X-Accel-Buffering"], "no");
            assert.deepEqual(res.chunks, [`retry: ${RETRY_MS}\n\n`]);
        });

        it("sends each position as a position event", async () => {
            const service = fakeService();
            const res = fakeResponse();
            await createPositionStreamController(service).stream(req, res);

            service.onPosition(position);

            assert.equal(res.chunks.at(-1), `event: position\ndata: ${JSON.stringify(position)}\n\n`);
        });

        it("sends a comment line at each heartbeat to keep the connection open", async () => {
            const res = fakeResponse();
            await createPositionStreamController(fakeService()).stream(req, res);

            mock.timers.tick(HEARTBEAT_MS);
            mock.timers.tick(HEARTBEAT_MS);

            assert.deepEqual(res.chunks.slice(1), [": ping\n\n", ": ping\n\n"]);
            assert.ok(HEARTBEAT_MS < 30_000, "below the usual idle timeout of proxies");
        });

        it("stops following the trip and the heartbeat when the client leaves", async () => {
            const service = fakeService();
            const res = fakeResponse();
            await createPositionStreamController(service).stream(req, res);

            res.emit("close");
            await Promise.resolve();
            mock.timers.tick(HEARTBEAT_MS);
            service.onPosition(position);

            assert.equal(service.stop.mock.callCount(), 1);
            assert.deepEqual(res.chunks, [`retry: ${RETRY_MS}\n\n`], "nothing written after close");
        });

        it("stops following at once when the client left during the subscription", async () => {
            let subscribed;
            const service = fakeService({ waitFor: new Promise((resolve) => (subscribed = resolve)) });
            const res = fakeResponse();

            const pending = createPositionStreamController(service).stream(req, res);
            res.emit("close");
            subscribed();
            await pending;

            assert.equal(service.stop.mock.callCount(), 1);
            assert.equal(res.writeHead.mock.callCount(), 0, "no stream opened for a client that is gone");
        });

        it("logs a failed unsubscribe instead of throwing", async () => {
            const errors = mock.method(console, "error", () => {});
            const service = fakeService();
            service.stop.mock.mockImplementation(async () => {
                throw new Error("connection lost");
            });
            const res = fakeResponse();
            await createPositionStreamController(service).stream(req, res);

            res.emit("close");
            await new Promise((resolve) => setImmediate(resolve));

            assert.match(errors.mock.calls[0].arguments[0], /trip 42.*connection lost/);
        });

        it("lets the 503 of the service reach errorHandler, before any header is sent", async () => {
            const service = {
                follow: mock.fn(async () => {
                    throw new AppError(503, "SERVICE_UNAVAILABLE", "Live tracking is temporarily unavailable");
                }),
            };
            const res = fakeResponse();

            await assert.rejects(createPositionStreamController(service).stream(req, res), { status: 503 });
            assert.equal(res.writeHead.mock.callCount(), 0);
            assert.equal(res.chunks.length, 0);
        });

        it("is exported with the real service", () => {
            assert.equal(typeof positionStreamController.stream, "function");
        });
    });
});
