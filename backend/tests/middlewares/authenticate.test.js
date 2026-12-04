import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { createAuthenticate } from "../../middlewares/authenticate.js";
import { ErrorCodes } from "../../utils/AppError.js";

const SECRET = "test-secret-with-enough-length-for-hs256";

const sign = (claims = {}, options = {}) =>
    jwt.sign({ sub: "user-1", role: "passager", jti: "jti-1", ...claims }, SECRET, {
        algorithm: "HS256",
        expiresIn: "15m",
        ...options,
    });

const buildMiddleware = (isRevoked = async () => false) => {
    const revocationModel = { isRevoked: mock.fn(isRevoked) };
    const middleware = createAuthenticate({ revocationModel, getSecret: () => SECRET });
    return { middleware, revocationModel };
};

const call = async (middleware, authorization) => {
    const req = { headers: authorization === undefined ? {} : { authorization } };
    const next = mock.fn();
    await middleware(req, {}, next);
    return { req, next };
};

const expectError = (promise, status, code) => assert.rejects(promise, (err) => err.status === status && err.code === code);

describe("authenticate", () => {
    it("sets req.user and calls next for a valid token", async () => {
        const { middleware, revocationModel } = buildMiddleware();
        const { req, next } = await call(middleware, `Bearer ${sign({ role: "conducteur" })}`);

        assert.deepEqual(req.user, { sub: "user-1", role: "conducteur", jti: "jti-1" });
        assert.equal(next.mock.callCount(), 1);
        assert.equal(revocationModel.isRevoked.mock.callCount(), 1);
        const arg = revocationModel.isRevoked.mock.calls[0].arguments[0];
        assert.equal(arg.jti, "jti-1");
        assert.equal(arg.sub, "user-1");
        assert.equal(Number.isInteger(arg.iat), true);
    });

    it("returns 401 when the Authorization header is missing", async () => {
        const { middleware } = buildMiddleware();
        await expectError(call(middleware, undefined), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 401 when the scheme is not Bearer", async () => {
        const { middleware } = buildMiddleware();
        await expectError(call(middleware, `Basic ${sign()}`), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 401 for a malformed token", async () => {
        const { middleware } = buildMiddleware();
        await expectError(call(middleware, "Bearer not-a-jwt"), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 401 for a token signed with another secret", async () => {
        const { middleware } = buildMiddleware();
        const token = jwt.sign({ sub: "user-1", role: "passager", jti: "jti-1" }, "other-secret", { expiresIn: "15m" });
        await expectError(call(middleware, `Bearer ${token}`), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 401 for an expired token", async () => {
        const { middleware } = buildMiddleware();
        await expectError(call(middleware, `Bearer ${sign({}, { expiresIn: -10 })}`), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 401 for an unsigned (alg none) token", async () => {
        const { middleware } = buildMiddleware();
        const token = jwt.sign({ sub: "user-1", role: "admin", jti: "jti-1" }, "", { algorithm: "none" });
        await expectError(call(middleware, `Bearer ${token}`), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 401 for a token signed with another algorithm than HS256", async () => {
        const { middleware } = buildMiddleware();
        await expectError(call(middleware, `Bearer ${sign({}, { algorithm: "HS512" })}`), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 401 when a required claim is missing or invalid", async () => {
        const { middleware } = buildMiddleware();
        const noJti = jwt.sign({ sub: "user-1", role: "passager" }, SECRET, { expiresIn: "15m" });
        await expectError(call(middleware, `Bearer ${noJti}`), 401, ErrorCodes.UNAUTHORIZED);
        await expectError(call(middleware, `Bearer ${sign({ role: "root" })}`), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 401 when the token is revoked", async () => {
        const { middleware } = buildMiddleware(async () => true);
        await expectError(call(middleware, `Bearer ${sign()}`), 401, ErrorCodes.UNAUTHORIZED);
    });

    it("returns 503 when the revocation check fails", async () => {
        const { middleware } = buildMiddleware(async () => {
            throw new Error("Redis down");
        });
        await expectError(call(middleware, `Bearer ${sign()}`), 503, ErrorCodes.SERVICE_UNAVAILABLE);
    });

    it("does not leave req.user set when the token is rejected", async () => {
        const { middleware } = buildMiddleware(async () => true);
        const req = { headers: { authorization: `Bearer ${sign()}` } };
        await assert.rejects(middleware(req, {}, () => {}));
        assert.equal(req.user, undefined);
    });

    it("throws a plain error (500) when JWT_SECRET is not configured", async () => {
        const middleware = createAuthenticate({
            revocationModel: { isRevoked: async () => false },
            getSecret: () => undefined,
        });
        await assert.rejects(
            call(middleware, `Bearer ${sign()}`),
            (err) => !("status" in err) && /JWT_SECRET/.test(err.message),
        );
    });
});
