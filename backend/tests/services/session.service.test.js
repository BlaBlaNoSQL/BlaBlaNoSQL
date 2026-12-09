import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { REFRESH_TTL_SECONDS } from "../../models/refreshToken.model.js";
import { createSessionService, REUSE_GRACE_SECONDS } from "../../services/session.service.js";
import { AppError } from "../../utils/AppError.js";

const NOW = 1_796_492_400;
const OLD = "A".repeat(43);
const NEW = "B".repeat(43);
const USER = { userId: "user-1", role: "conducteur" };

/** Service with doubles for every dependency; `overrides` replaces some of them. */
function setup(overrides = {}) {
    const deps = {
        refreshes: {
            create: mock.fn(async () => {}),
            consume: mock.fn(async () => ({ ...USER, issuedAt: NOW - 3600 })),
            find: mock.fn(async () => ({ ...USER, issuedAt: NOW - 3600 })),
            remove: mock.fn(async () => {}),
            markUsed: mock.fn(async () => {}),
            findUsed: mock.fn(async () => null),
        },
        revocation: {
            revoke: mock.fn(async () => {}),
            revokeAllForUser: mock.fn(async () => {}),
            isRevoked: mock.fn(async () => false),
        },
        tokens: { sign: mock.fn(() => "signed.jwt.token") },
        now: () => NOW,
        newToken: () => NEW,
        ...overrides,
    };
    return { deps, service: createSessionService(deps) };
}

const status = (code) => (err) => err instanceof AppError && err.status === code;

describe("sessionService", () => {
    describe("open", () => {
        it("stores a refresh token for the user and returns it with an access token", async () => {
            const { deps, service } = setup();

            assert.deepEqual(await service.open(USER), { accessToken: "signed.jwt.token", refreshToken: NEW });
            assert.deepEqual(deps.refreshes.create.mock.calls[0].arguments, [NEW, { ...USER, issuedAt: NOW }]);
            assert.deepEqual(deps.tokens.sign.mock.calls[0].arguments[0], USER);
        });

        it("generates 43-character random tokens that never repeat", async () => {
            const service = createSessionService({ refreshes: { create: async () => {} }, tokens: { sign: () => "t" } });
            const first = (await service.open(USER)).refreshToken;
            const second = (await service.open(USER)).refreshToken;

            assert.match(first, /^[A-Za-z0-9_-]{43}$/);
            assert.notEqual(first, second);
        });

        it("signs no access token when Redis refuses the refresh token", async () => {
            const { deps, service } = setup();
            deps.refreshes.create.mock.mockImplementation(async () => {
                throw new Error("Connection is closed");
            });
            await assert.rejects(service.open(USER), status(503));
            assert.equal(deps.tokens.sign.mock.callCount(), 0);
        });
    });

    describe("refresh", () => {
        it("rotates: the old token is consumed and remembered, a new pair is issued with the same role", async () => {
            const { deps, service } = setup();
            deps.refreshes.consume.mock.mockImplementation(async () => ({ ...USER, issuedAt: NOW - 3600 }));

            assert.deepEqual(await service.refresh(OLD), { accessToken: "signed.jwt.token", refreshToken: NEW });
            assert.deepEqual(deps.refreshes.consume.mock.calls[0].arguments, [OLD]);
            assert.deepEqual(deps.refreshes.markUsed.mock.calls[0].arguments, [
                OLD,
                { userId: "user-1", usedAt: NOW },
                NOW - 3600 + REFRESH_TTL_SECONDS,
            ]);
            assert.deepEqual(deps.refreshes.create.mock.calls[0].arguments, [NEW, { ...USER, issuedAt: NOW }]);
            assert.deepEqual(deps.tokens.sign.mock.calls[0].arguments[0], USER);
        });

        it("answers 401 without touching Redis when the cookie is missing or malformed", async () => {
            const { deps, service } = setup();
            for (const bad of [undefined, "", "short", "A".repeat(42), "A".repeat(44), `${"A".repeat(42)}!`, 42]) {
                await assert.rejects(service.refresh(bad), status(401));
            }
            assert.equal(deps.refreshes.consume.mock.callCount(), 0);
        });

        it("answers 401 without revoking anything for an unknown or expired token", async () => {
            const { deps, service } = setup();
            deps.refreshes.consume.mock.mockImplementation(async () => null);

            await assert.rejects(service.refresh(OLD), status(401));
            assert.equal(deps.revocation.revokeAllForUser.mock.callCount(), 0);
        });

        it("answers 401 without revoking when the token comes back within the grace delay (two tabs)", async () => {
            const { deps, service } = setup();
            deps.refreshes.consume.mock.mockImplementation(async () => null);
            deps.refreshes.findUsed.mock.mockImplementation(async () => ({
                userId: "user-1",
                usedAt: NOW - REUSE_GRACE_SECONDS,
            }));

            await assert.rejects(service.refresh(OLD), status(401));
            assert.equal(deps.revocation.revokeAllForUser.mock.callCount(), 0);
        });

        it("revokes every token of the user when a used token comes back after the grace delay (theft)", async () => {
            const { deps, service } = setup();
            deps.refreshes.consume.mock.mockImplementation(async () => null);
            deps.refreshes.findUsed.mock.mockImplementation(async () => ({
                userId: "user-1",
                usedAt: NOW - REUSE_GRACE_SECONDS - 1,
            }));

            await assert.rejects(service.refresh(OLD), status(401));
            assert.deepEqual(deps.revocation.revokeAllForUser.mock.calls[0].arguments, ["user-1"]);
        });

        it("refuses a token issued before a revocation of the user, and issues nothing", async () => {
            const { deps, service } = setup();
            deps.revocation.isRevoked.mock.mockImplementation(async () => true);

            await assert.rejects(service.refresh(OLD), status(401));
            assert.deepEqual(deps.revocation.isRevoked.mock.calls[0].arguments[0], {
                jti: OLD,
                sub: "user-1",
                iat: NOW - 3600,
            });
            assert.equal(deps.refreshes.create.mock.callCount(), 0);
            assert.equal(deps.tokens.sign.mock.callCount(), 0);
        });

        it("answers 503, never a token, when Redis is down", async () => {
            const { deps, service } = setup();
            deps.refreshes.consume.mock.mockImplementation(async () => {
                throw new Error("Connection is closed");
            });
            await assert.rejects(service.refresh(OLD), status(503));
            assert.equal(deps.tokens.sign.mock.callCount(), 0);
        });
    });

    describe("close", () => {
        const CLAIMS = { sub: "user-1", jti: "access-jti", exp: NOW + 600 };

        it("revokes the access token until it expires and deletes the refresh token of the user", async () => {
            const { deps, service } = setup();

            await service.close({ claims: CLAIMS, refreshToken: OLD });

            assert.deepEqual(deps.revocation.revoke.mock.calls[0].arguments, ["access-jti", NOW + 600]);
            assert.deepEqual(deps.refreshes.remove.mock.calls[0].arguments, [OLD]);
        });

        it("keeps the refresh token of another user: a cookie that is not this user's is not deleted", async () => {
            const { deps, service } = setup();
            deps.refreshes.find.mock.mockImplementation(async () => ({
                userId: "someone-else",
                role: "passager",
                issuedAt: NOW,
            }));

            await service.close({ claims: CLAIMS, refreshToken: OLD });

            assert.equal(deps.revocation.revoke.mock.callCount(), 1);
            assert.equal(deps.refreshes.remove.mock.callCount(), 0);
        });

        it("still revokes the access token when there is no cookie or a malformed one", async () => {
            const { deps, service } = setup();

            await service.close({ claims: CLAIMS });
            await service.close({ claims: CLAIMS, refreshToken: "nope" });

            assert.equal(deps.revocation.revoke.mock.callCount(), 2);
            assert.equal(deps.refreshes.find.mock.callCount(), 0);
        });

        it("answers 503 when Redis is down: the logout is not silently skipped", async () => {
            const { deps, service } = setup();
            deps.revocation.revoke.mock.mockImplementation(async () => {
                throw new Error("Connection is closed");
            });
            await assert.rejects(service.close({ claims: CLAIMS, refreshToken: OLD }), status(503));
        });
    });
});
