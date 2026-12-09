import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { closeAtTokenExpiry, limitStreams, MAX_STREAMS_PER_USER } from "../../middlewares/streamGuard.js";

const makeRes = () => Object.assign(new EventEmitter(), { end: mock.fn() });
const status = (code) => (err) => err.status === code;

describe("limitStreams", () => {
    const open = (guard, sub, res = makeRes()) => {
        const next = mock.fn();
        guard({ user: { sub } }, res, next);
        return { res, next };
    };

    it("lets a user open up to the limit, then answers 429", () => {
        const guard = limitStreams({ max: 2 });
        open(guard, "u1");
        open(guard, "u1");
        assert.throws(() => open(guard, "u1"), status(429));
    });

    it("counts each user on his own", () => {
        const guard = limitStreams({ max: 1 });
        open(guard, "u1");
        assert.equal(open(guard, "u2").next.mock.callCount(), 1);
    });

    it("frees the slot when a stream closes", () => {
        const guard = limitStreams({ max: 1 });
        const first = open(guard, "u1");
        assert.throws(() => open(guard, "u1"), status(429));
        first.res.emit("close");
        assert.equal(open(guard, "u1").next.mock.callCount(), 1);
    });

    it("does not give back a slot twice for a stream that closes twice", () => {
        const guard = limitStreams({ max: 2 });
        const first = open(guard, "u1");
        open(guard, "u1");
        first.res.emit("close");
        first.res.emit("close");
        open(guard, "u1");
        assert.throws(() => open(guard, "u1"), status(429));
    });

    it("allows 5 streams by default", () => {
        assert.equal(MAX_STREAMS_PER_USER, 5);
        const guard = limitStreams();
        for (let i = 0; i < 5; i++) open(guard, "u1");
        assert.throws(() => open(guard, "u1"), status(429));
    });

    it("answers 401 without an authenticated user", () => {
        assert.throws(() => limitStreams()({}, makeRes(), mock.fn()), status(401));
    });
});

describe("closeAtTokenExpiry", () => {
    const NOW = 1_000_000_000_000;

    const setup = (exp) => {
        const setTimer = mock.fn(() => ({ unref() {} }));
        const clearTimer = mock.fn();
        const res = makeRes();
        const next = mock.fn();
        closeAtTokenExpiry({ now: () => NOW, setTimer, clearTimer })({ user: { sub: "u1", exp } }, res, next);
        return { setTimer, clearTimer, res, next };
    };

    it("ends the stream when the token expires", () => {
        const { setTimer, res, next } = setup(NOW / 1000 + 900);
        assert.equal(next.mock.callCount(), 1);
        assert.equal(setTimer.mock.calls[0].arguments[1], 900_000);
        setTimer.mock.calls[0].arguments[0]();
        assert.equal(res.end.mock.callCount(), 1);
    });

    it("ends at once a token that has already expired", () => {
        const { setTimer } = setup(NOW / 1000 - 10);
        assert.equal(setTimer.mock.calls[0].arguments[1], 0);
    });

    it("never waits longer than a timer can", () => {
        const { setTimer } = setup(NOW / 1000 + 10 * 365 * 24 * 3600);
        assert.equal(setTimer.mock.calls[0].arguments[1], 2 ** 31 - 1);
    });

    it("cancels the timer when the client leaves first", () => {
        const { clearTimer, res } = setup(NOW / 1000 + 900);
        res.emit("close");
        assert.equal(clearTimer.mock.callCount(), 1);
    });

    it("answers 401 without a user or without an expiry date", () => {
        const guard = closeAtTokenExpiry();
        assert.throws(() => guard({}, makeRes(), mock.fn()), status(401));
        assert.throws(() => guard({ user: { sub: "u1" } }, makeRes(), mock.fn()), status(401));
    });
});
