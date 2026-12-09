import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { authorize } from "../../middlewares/authorize.js";
import { ErrorCodes } from "../../utils/AppError.js";

const run = (middleware, user) => {
    const next = mock.fn();
    middleware({ user }, {}, next);
    return next;
};

describe("authorize", () => {
    it("throws 401 when there is no authenticated user", () => {
        assert.throws(
            () => run(authorize("passager"), undefined),
            (err) => err.status === 401 && err.code === ErrorCodes.UNAUTHORIZED,
        );
    });

    it("calls next when the role is allowed", () => {
        const next = run(authorize("admin"), { sub: "u1", role: "admin" });
        assert.equal(next.mock.callCount(), 1);
    });

    it("throws 403 when the role is not allowed", () => {
        assert.throws(
            () => run(authorize("admin"), { sub: "u1", role: "passager" }),
            (err) => err.status === 403 && err.code === ErrorCodes.FORBIDDEN,
        );
    });

    it("lets a conducteur through routes open to passager", () => {
        const next = run(authorize("passager"), { sub: "u1", role: "conducteur" });
        assert.equal(next.mock.callCount(), 1);
    });

    it("does not let a passager through conducteur routes", () => {
        assert.throws(
            () => run(authorize("conducteur"), { sub: "u1", role: "passager" }),
            (err) => err.status === 403,
        );
    });

    it("does not let a conducteur through admin routes", () => {
        assert.throws(
            () => run(authorize("admin"), { sub: "u1", role: "conducteur" }),
            (err) => err.status === 403,
        );
    });

    it("does not let an admin through passager-only routes", () => {
        assert.throws(
            () => run(authorize("passager"), { sub: "u1", role: "admin" }),
            (err) => err.status === 403,
        );
    });

    it("rejects an unknown role", () => {
        assert.throws(
            () => run(authorize("passager", "conducteur", "admin"), { sub: "u1", role: "hacker" }),
            (err) => err.status === 403,
        );
    });
});
