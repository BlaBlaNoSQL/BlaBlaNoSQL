import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createAuthController } from "../../controllers/auth.controller.js";

const REFRESH = "R".repeat(43);

/** Response double that records what the controller sends. */
function fakeRes() {
    const res = { sent: undefined, cookies: {}, cleared: [] };
    res.cookie = (name, value, options) => (res.cookies[name] = { value, options });
    res.clearCookie = (name) => res.cleared.push(name);
    res.status = (code) => ((res.statusCode = code), res);
    res.json = (body) => ((res.sent = body), res);
    res.end = () => res;
    return res;
}

describe("authController", () => {
    it("login puts the refresh token in the cookie and only the access token in the body", async () => {
        const service = { login: mock.fn(async () => ({ accessToken: "access", refreshToken: REFRESH })) };
        const res = fakeRes();

        await createAuthController(service, {}).login({ body: { email: "a@b.fr", password: "x" }, ip: "203.0.113.7" }, res);

        assert.deepEqual(res.sent, { accessToken: "access" });
        assert.equal(res.cookies.refresh_token.value, REFRESH);
        assert.equal(res.cookies.refresh_token.options.httpOnly, true);
        assert.deepEqual(service.login.mock.calls[0].arguments[0], { email: "a@b.fr", password: "x", ip: "203.0.113.7" });
    });

    it("refresh reads the cookie and sets the rotated one", async () => {
        const sessions = { refresh: mock.fn(async () => ({ accessToken: "access2", refreshToken: "N".repeat(43) })) };
        const res = fakeRes();
        const req = { get: () => `refresh_token=${REFRESH}` };

        await createAuthController({}, sessions).refresh(req, res);

        assert.deepEqual(sessions.refresh.mock.calls[0].arguments, [REFRESH]);
        assert.deepEqual(res.sent, { accessToken: "access2" });
        assert.equal(res.cookies.refresh_token.value, "N".repeat(43));
    });

    it("logout closes the session of the verified token, clears the cookie and answers 204", async () => {
        const sessions = { close: mock.fn(async () => {}) };
        const res = fakeRes();
        const claims = { sub: "user-1", jti: "j", exp: 1 };

        await createAuthController({}, sessions).logout({ user: claims, get: () => `refresh_token=${REFRESH}` }, res);

        assert.deepEqual(sessions.close.mock.calls[0].arguments[0], { claims, refreshToken: REFRESH });
        assert.deepEqual(res.cleared, ["refresh_token"]);
        assert.equal(res.statusCode, 204);
    });

    it("logout keeps the cookie when Redis is down: the session is still open", async () => {
        const sessions = {
            close: async () => {
                throw new Error("503");
            },
        };
        const res = fakeRes();

        await assert.rejects(createAuthController({}, sessions).logout({ user: {}, get: () => undefined }, res));
        assert.deepEqual(res.cleared, []);
    });
});
