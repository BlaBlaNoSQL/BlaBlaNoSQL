import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createPositionStreamService, positionStreamService } from "../../services/positionStream.service.js";
import { AppError } from "../../utils/AppError.js";

const position = { lat: 45.8336, lon: 1.2611, speed: 87, ts: "2026-12-18T17:42:05Z", progress: 0.37 };

/** Fake model: keeps the listener so that a test can publish on the channel. */
function fakeModel() {
    const stop = mock.fn(async () => {});
    const model = {
        listener: undefined,
        stop,
        subscribe: mock.fn(async (tripId, listener) => {
            model.listener = listener;
            return stop;
        }),
    };
    return model;
}

describe("positionStreamService", () => {
    describe("follow", () => {
        beforeEach(() => mock.method(console, "error", () => {}));
        afterEach(() => mock.restoreAll());

        it("subscribes to the trip and returns the function that stops following it", async () => {
            const model = fakeModel();
            const service = createPositionStreamService(model);

            const stop = await service.follow("42", () => {});

            assert.equal(model.subscribe.mock.calls[0].arguments[0], "42");
            await stop();
            assert.equal(model.stop.mock.callCount(), 1);
        });

        it("passes each published position to the follower", async () => {
            const model = fakeModel();
            const received = [];
            await createPositionStreamService(model).follow("42", (p) => received.push(p));

            model.listener(JSON.stringify(position));
            model.listener(JSON.stringify({ ...position, progress: 0.38 }));

            assert.deepEqual(received, [position, { ...position, progress: 0.38 }]);
        });

        it("keeps only the fields of a position", async () => {
            const model = fakeModel();
            const received = [];
            await createPositionStreamService(model).follow("42", (p) => received.push(p));

            model.listener(JSON.stringify({ ...position, driverEmail: "hidden@example.test" }));

            assert.deepEqual(received, [position]);
        });

        it("accepts the bounds: progress 0 and 1, speed 0", async () => {
            const model = fakeModel();
            const received = [];
            await createPositionStreamService(model).follow("42", (p) => received.push(p));

            model.listener(JSON.stringify({ ...position, speed: 0, progress: 0 }));
            model.listener(JSON.stringify({ ...position, progress: 1 }));

            assert.equal(received.length, 2);
        });

        it("passes on a position without speed (optional when recorded)", async () => {
            const model = fakeModel();
            const received = [];
            await createPositionStreamService(model).follow("42", (p) => received.push(p));

            model.listener(JSON.stringify({ ...position, speed: null }));

            assert.deepEqual(received, [{ ...position, speed: null }]);
        });

        for (const [label, message] of [
            ["invalid JSON", "{not json"],
            ["null", "null"],
            ["a number", "42"],
            ["a missing field", JSON.stringify({ lat: 45.8, lon: 1.26, speed: 87, ts: position.ts })],
            ["a coordinate that is not a number", JSON.stringify({ ...position, lat: "45.8" })],
            ["a time that is not a string", JSON.stringify({ ...position, ts: 1797615725000 })],
        ]) {
            it(`skips and logs a message with ${label}, without ending the stream`, async () => {
                const model = fakeModel();
                const received = [];
                await createPositionStreamService(model).follow("42", (p) => received.push(p));

                model.listener(message);
                model.listener(JSON.stringify(position));

                assert.deepEqual(received, [position]);
                assert.equal(console.error.mock.callCount(), 1);
                assert.match(console.error.mock.calls[0].arguments[0], /trip 42/);
            });
        }

        it("answers 503 when Redis cannot be reached, and logs the cause", async () => {
            const model = {
                subscribe: mock.fn(async () => {
                    throw new Error("connection refused");
                }),
            };

            await assert.rejects(
                createPositionStreamService(model).follow("42", () => {}),
                (err) => {
                    assert.ok(err instanceof AppError);
                    assert.equal(err.status, 503);
                    assert.equal(err.code, "SERVICE_UNAVAILABLE");
                    assert.doesNotMatch(err.message, /connection refused/);
                    return true;
                },
            );
            assert.match(console.error.mock.calls[0].arguments[0], /connection refused/);
        });

        it("uses the Redis model by default, which needs connectRedis", async () => {
            await assert.rejects(
                positionStreamService.follow("42", () => {}),
                { status: 503 },
            );
        });
    });
});
