import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
    createTokenRevocationModel,
    REVOKE_ALL_TTL_SECONDS,
    tokenRevocationModel,
} from "../../models/tokenRevocation.model.js";

const NOW = 1_796_492_400;
const at = () => NOW;

/** Fake client whose mGet answers with the given values. */
function clientReturning(values) {
    return { mGet: mock.fn(async () => values) };
}

describe("tokenRevocationModel", () => {
    describe("revoke", () => {
        it("stores the jti until the token expires", async () => {
            const client = { set: mock.fn(async () => "OK") };
            const model = createTokenRevocationModel(() => client, at);

            await model.revoke("abc", NOW + 600);

            assert.deepEqual(client.set.mock.calls[0].arguments, [
                "jwt:revoked:abc",
                "1",
                { expiration: { type: "EXAT", value: NOW + 600 } },
            ]);
        });

        it("writes nothing for a token that has already expired", async () => {
            const client = { set: mock.fn() };
            const model = createTokenRevocationModel(() => client, at);

            await model.revoke("abc", NOW);

            assert.equal(client.set.mock.callCount(), 0);
        });

        it("compares with the real clock by default", async () => {
            const client = { set: mock.fn(async () => "OK") };
            const model = createTokenRevocationModel(() => client);

            await model.revoke("old", 1_000_000_000);
            await model.revoke("new", Math.floor(Date.now() / 1000) + 600);

            assert.equal(client.set.mock.callCount(), 1);
            assert.equal(client.set.mock.calls[0].arguments[0], "jwt:revoked:new");
        });
    });

    it("fails before connectRedis instead of answering not revoked", async () => {
        await assert.rejects(tokenRevocationModel.isRevoked({ jti: "abc", sub: "user-1", iat: NOW }), TypeError);
    });

    describe("revokeAllForUser", () => {
        it("stores the revocation date for the lifetime of a refresh token", async () => {
            const client = { set: mock.fn(async () => "OK") };
            const model = createTokenRevocationModel(() => client, at);

            await model.revokeAllForUser("user-1");

            assert.deepEqual(client.set.mock.calls[0].arguments, [
                "jwt:revoked-before:user-1",
                String(NOW),
                { expiration: { type: "EX", value: REVOKE_ALL_TTL_SECONDS } },
            ]);
            assert.equal(REVOKE_ALL_TTL_SECONDS, 7 * 24 * 3600);
        });
    });

    describe("isRevoked", () => {
        const claims = { jti: "abc", sub: "user-1", iat: NOW };

        it("reads both keys in one round trip", async () => {
            const client = clientReturning([null, null]);
            const model = createTokenRevocationModel(() => client, at);

            assert.equal(await model.isRevoked(claims), false);
            assert.deepEqual(client.mGet.mock.calls[0].arguments, [["jwt:revoked:abc", "jwt:revoked-before:user-1"]]);
        });

        it("refuses a revoked jti", async () => {
            const model = createTokenRevocationModel(() => clientReturning(["1", null]), at);
            assert.equal(await model.isRevoked(claims), true);
        });

        it("refuses a token issued before or in the second of a user-wide revocation", async () => {
            const model = createTokenRevocationModel(() => clientReturning([null, String(NOW)]), at);
            assert.equal(await model.isRevoked({ ...claims, iat: NOW - 60 }), true);
            assert.equal(await model.isRevoked({ ...claims, iat: NOW }), true);
        });

        it("accepts a token issued after a user-wide revocation", async () => {
            const model = createTokenRevocationModel(() => clientReturning([null, String(NOW)]), at);
            assert.equal(await model.isRevoked({ ...claims, iat: NOW + 1 }), false);
        });

        it("propagates a Redis failure, so that the request is refused", async () => {
            const client = { mGet: async () => Promise.reject(new Error("Connection is closed")) };
            const model = createTokenRevocationModel(() => client, at);
            await assert.rejects(model.isRevoked(claims), /Connection is closed/);
        });
    });
});
