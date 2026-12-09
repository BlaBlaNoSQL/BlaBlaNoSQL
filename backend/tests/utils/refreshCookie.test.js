import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { clearRefreshCookie, readRefreshCookie, REFRESH_COOKIE, setRefreshCookie } from "../../utils/refreshCookie.js";

const requestWith = (cookie) => ({ get: (name) => (name.toLowerCase() === "cookie" ? cookie : undefined) });

describe("refreshCookie", () => {
    describe("setRefreshCookie", () => {
        it("sets an httpOnly, Secure, SameSite=Strict cookie on /api/auth for seven days", () => {
            const res = { cookie: mock.fn() };
            setRefreshCookie(res, "token");

            assert.deepEqual(res.cookie.mock.calls[0].arguments, [
                REFRESH_COOKIE,
                "token",
                { httpOnly: true, secure: true, sameSite: "strict", path: "/api/auth", maxAge: 7 * 24 * 60 * 60 * 1000 },
            ]);
        });
    });

    describe("clearRefreshCookie", () => {
        it("clears it with the same path and flags, or the browser keeps it", () => {
            const res = { clearCookie: mock.fn() };
            clearRefreshCookie(res);

            assert.deepEqual(res.clearCookie.mock.calls[0].arguments, [
                REFRESH_COOKIE,
                { httpOnly: true, secure: true, sameSite: "strict", path: "/api/auth" },
            ]);
        });
    });

    describe("readRefreshCookie", () => {
        it("finds the cookie among others", () => {
            assert.equal(readRefreshCookie(requestWith(`theme=dark; ${REFRESH_COOKIE}=abc_-9; lang=fr`)), "abc_-9");
        });

        it("keeps an = inside the value", () => {
            assert.equal(readRefreshCookie(requestWith(`${REFRESH_COOKIE}=a=b`)), "a=b");
        });

        it("returns undefined without a Cookie header or without this cookie", () => {
            assert.equal(readRefreshCookie(requestWith(undefined)), undefined);
            assert.equal(readRefreshCookie(requestWith("theme=dark")), undefined);
            assert.equal(readRefreshCookie(requestWith(`x${REFRESH_COOKIE}=abc`)), undefined);
        });
    });
});
