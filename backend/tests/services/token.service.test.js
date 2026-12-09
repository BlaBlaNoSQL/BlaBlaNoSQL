import { describe, it, before, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { createTokenService } from "../../services/token.service.js";

const SECRET = "test_secret_of_at_least_32_characters";
const USER = { userId: "11111111-1111-4111-8111-111111111111", role: "conducteur" };

const notRevoked = { isRevoked: async () => false };

/** @param {Promise<unknown>} promise */
const rejectsWith = (promise, status) => assert.rejects(promise, (err) => err.status === status);

describe("tokenService", () => {
    before(() => {
        process.env.JWT_SECRET = SECRET;
        process.env.JWT_EXPIRES_IN = "15m";
    });

    it("signs an HS256 token with sub, role, jti, iat and exp only", () => {
        const token = createTokenService({ revocation: notRevoked }).sign(USER);
        const { header, payload } = jwt.decode(token, { complete: true });

        assert.equal(header.alg, "HS256");
        assert.deepEqual(Object.keys(payload).sort(), ["exp", "iat", "jti", "role", "sub"]);
        assert.equal(payload.sub, USER.userId);
        assert.equal(payload.exp - payload.iat, 15 * 60);
    });

    it("verifies a valid token and returns its claims", async () => {
        const service = createTokenService({ revocation: notRevoked });
        const token = service.sign(USER);
        const claims = await service.verify(token);

        assert.deepEqual(Object.keys(claims).sort(), ["exp", "jti", "role", "sub"]);
        assert.equal(claims.sub, USER.userId);
        assert.equal(claims.role, "conducteur");
        assert.equal(typeof claims.jti, "string");
        // exp is needed to revoke the token at logout until it expires
        assert.equal(claims.exp, jwt.decode(token).exp);
    });

    it("refuses an expired token with 401", async () => {
        const token = jwt.sign({ role: "passager", exp: Math.floor(Date.now() / 1000) - 10 }, SECRET, {
            subject: USER.userId,
            jwtid: "j1",
        });
        await rejectsWith(createTokenService({ revocation: notRevoked }).verify(token), 401);
    });

    it("refuses a token signed with another secret with 401", async () => {
        const token = jwt.sign({ role: "admin" }, "another_secret_of_at_least_32_chars!", { subject: "x", jwtid: "j1" });
        await rejectsWith(createTokenService({ revocation: notRevoked }).verify(token), 401);
    });

    it("refuses a token with alg none with 401", async () => {
        const token = jwt.sign({ role: "admin" }, null, { algorithm: "none", subject: "x", jwtid: "j1" });
        await rejectsWith(createTokenService({ revocation: notRevoked }).verify(token), 401);
    });

    it("refuses a modified payload with 401", async () => {
        const service = createTokenService({ revocation: notRevoked });
        const [header, , signature] = service.sign(USER).split(".");
        const payload = Buffer.from(JSON.stringify({ sub: USER.userId, role: "admin", jti: "j1" })).toString("base64url");
        await rejectsWith(service.verify(`${header}.${payload}.${signature}`), 401);
    });

    it("refuses a token without jti with 401", async () => {
        const token = jwt.sign({ role: "passager" }, SECRET, { subject: USER.userId });
        await rejectsWith(createTokenService({ revocation: notRevoked }).verify(token), 401);
    });

    it("refuses a revoked token with 401", async () => {
        const isRevoked = mock.fn(async () => true);
        const service = createTokenService({ revocation: { isRevoked } });
        await rejectsWith(service.verify(service.sign(USER)), 401);
        assert.equal(isRevoked.mock.calls[0].arguments[0].sub, USER.userId);
    });

    it("answers 503 when the revocation check fails, never accepting the token", async () => {
        mock.method(console, "error", () => {});
        const service = createTokenService({ revocation: { isRevoked: async () => Promise.reject(new Error("down")) } });
        await rejectsWith(service.verify(service.sign(USER)), 503);
        mock.restoreAll();
    });

    it("revokes a token by its jti until its expiry (logout)", async () => {
        const revoke = mock.fn(async () => {});
        await createTokenService({ revocation: { revoke } }).revoke({ sub: USER.userId, jti: "j1", exp: 1_900_000_000 });
        assert.deepEqual(revoke.mock.calls[0].arguments, ["j1", 1_900_000_000]);
    });

    it("answers 503 when the revocation cannot be written", async () => {
        mock.method(console, "error", () => {});
        const service = createTokenService({ revocation: { revoke: async () => Promise.reject(new Error("down")) } });
        await rejectsWith(service.revoke({ jti: "j1", exp: 1_900_000_000 }), 503);
        mock.restoreAll();
    });

    it("refuses to work with a secret shorter than 32 characters", () => {
        process.env.JWT_SECRET = "short";
        assert.throws(() => createTokenService({ revocation: notRevoked }).sign(USER), /at least 32/);
        process.env.JWT_SECRET = SECRET;
    });
});
