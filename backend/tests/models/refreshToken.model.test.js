import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createRefreshTokenModel, REFRESH_TTL_SECONDS, refreshTokenModel } from "../../models/refreshToken.model.js";

const NOW = 1_796_492_400;
const STORED = JSON.stringify({ user_id: "user-1", role: "passager", issued_at: NOW });

describe("refreshTokenModel", () => {
    it("lasts seven days", () => {
        assert.equal(REFRESH_TTL_SECONDS, 7 * 24 * 60 * 60);
    });

    describe("create", () => {
        it("stores user_id, role and issued_at under the jti, for seven days", async () => {
            const client = { set: mock.fn(async () => "OK") };
            const model = createRefreshTokenModel(() => client);

            await model.create("abc", { userId: "user-1", role: "passager", issuedAt: NOW });

            assert.deepEqual(client.set.mock.calls[0].arguments, [
                "jwt:refresh:abc",
                STORED,
                { expiration: { type: "EX", value: REFRESH_TTL_SECONDS } },
            ]);
        });
    });

    describe("consume", () => {
        it("reads and deletes the token with one GETDEL", async () => {
            const client = { getDel: mock.fn(async () => STORED) };
            const model = createRefreshTokenModel(() => client);

            assert.deepEqual(await model.consume("abc"), { userId: "user-1", role: "passager", issuedAt: NOW });
            assert.deepEqual(client.getDel.mock.calls[0].arguments, ["jwt:refresh:abc"]);
        });

        it("returns null for an unknown or expired token", async () => {
            const model = createRefreshTokenModel(() => ({ getDel: async () => null }));
            assert.equal(await model.consume("abc"), null);
        });
    });

    describe("find and remove", () => {
        it("finds a token without deleting it", async () => {
            const client = { get: mock.fn(async () => STORED), getDel: mock.fn() };
            const model = createRefreshTokenModel(() => client);

            assert.deepEqual(await model.find("abc"), { userId: "user-1", role: "passager", issuedAt: NOW });
            assert.deepEqual(client.get.mock.calls[0].arguments, ["jwt:refresh:abc"]);
            assert.equal(client.getDel.mock.callCount(), 0);
        });

        it("returns null when the token is unknown", async () => {
            const model = createRefreshTokenModel(() => ({ get: async () => null }));
            assert.equal(await model.find("abc"), null);
        });

        it("deletes the token", async () => {
            const client = { del: mock.fn(async () => 1) };
            await createRefreshTokenModel(() => client).remove("abc");
            assert.deepEqual(client.del.mock.calls[0].arguments, ["jwt:refresh:abc"]);
        });
    });

    describe("markUsed and findUsed", () => {
        it("keeps the used jti until the token would have expired", async () => {
            const client = { set: mock.fn(async () => "OK") };
            const model = createRefreshTokenModel(() => client);

            await model.markUsed("abc", { userId: "user-1", usedAt: NOW + 60 }, NOW + REFRESH_TTL_SECONDS);

            assert.deepEqual(client.set.mock.calls[0].arguments, [
                "jwt:refresh-used:abc",
                JSON.stringify({ user_id: "user-1", used_at: NOW + 60 }),
                { expiration: { type: "EXAT", value: NOW + REFRESH_TTL_SECONDS } },
            ]);
        });

        it("reads who used a token and when", async () => {
            const raw = JSON.stringify({ user_id: "user-1", used_at: NOW });
            const model = createRefreshTokenModel(() => ({ get: async () => raw }));
            assert.deepEqual(await model.findUsed("abc"), { userId: "user-1", usedAt: NOW });
        });

        it("returns null for a token never used", async () => {
            const model = createRefreshTokenModel(() => ({ get: async () => null }));
            assert.equal(await model.findUsed("abc"), null);
        });
    });

    it("propagates a Redis failure, so that the refresh is refused", async () => {
        const model = createRefreshTokenModel(() => ({
            getDel: async () => {
                throw new Error("Connection is closed");
            },
        }));
        await assert.rejects(model.consume("abc"), /Connection is closed/);
    });

    it("fails before connectRedis instead of accepting a token", async () => {
        await assert.rejects(refreshTokenModel.consume("abc"), TypeError);
    });
});
