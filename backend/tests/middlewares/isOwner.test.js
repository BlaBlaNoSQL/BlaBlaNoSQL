import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { isOwner } from "../../middlewares/isOwner.js";
import { ErrorCodes } from "../../utils/AppError.js";

const run = async (getOwnerId, user) => {
    const middleware = isOwner(getOwnerId);
    const next = mock.fn();
    await middleware({ user, params: { id: "trip-1" } }, {}, next);
    return next;
};

describe("isOwner", () => {
    it("rejects with 401 when there is no authenticated user", async () => {
        await assert.rejects(
            run(async () => "user-1", undefined),
            (err) => err.status === 401 && err.code === ErrorCodes.UNAUTHORIZED,
        );
    });

    it("calls next when the user owns the resource", async () => {
        const next = await run(async () => "user-1", { sub: "user-1", role: "conducteur" });
        assert.equal(next.mock.callCount(), 1);
    });

    it("compares ids as strings", async () => {
        const next = await run(async () => 42, { sub: "42", role: "conducteur" });
        assert.equal(next.mock.callCount(), 1);
    });

    it("rejects with 403 when the user is not the owner", async () => {
        await assert.rejects(
            run(async () => "user-2", { sub: "user-1", role: "conducteur" }),
            (err) => err.status === 403 && err.code === ErrorCodes.FORBIDDEN,
        );
    });

    it("rejects with 404 when the resource does not exist", async () => {
        await assert.rejects(
            run(async () => null, { sub: "user-1", role: "conducteur" }),
            (err) => err.status === 404 && err.code === ErrorCodes.NOT_FOUND,
        );
        await assert.rejects(
            run(async () => undefined, { sub: "user-1", role: "conducteur" }),
            (err) => err.status === 404,
        );
    });

    it("does not bypass ownership for admins", async () => {
        await assert.rejects(
            run(async () => "user-2", { sub: "admin-1", role: "admin" }),
            (err) => err.status === 403,
        );
    });

    it("passes the request to getOwnerId", async () => {
        const getOwnerId = mock.fn(async () => "user-1");
        await run(getOwnerId, { sub: "user-1", role: "conducteur" });
        assert.equal(getOwnerId.mock.calls[0].arguments[0].params.id, "trip-1");
    });

    it("propagates errors thrown by getOwnerId", async () => {
        await assert.rejects(
            run(
                async () => {
                    throw new Error("db failure");
                },
                { sub: "user-1", role: "conducteur" },
            ),
            /db failure/,
        );
    });
});
