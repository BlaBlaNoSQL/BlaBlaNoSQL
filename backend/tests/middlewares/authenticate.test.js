import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createAuthenticate } from "../../middlewares/authenticate.js";
import { AppError } from "../../utils/AppError.js";

const CLAIMS = { sub: "11111111-1111-4111-8111-111111111111", role: "passager", jti: "j1" };

/** Fake request whose Authorization header is `authorization`. */
const request = (authorization) => ({ get: (name) => (name.toLowerCase() === "authorization" ? authorization : undefined) });

describe("authenticate", () => {
    it("sets req.user from a verified Bearer token", async () => {
        const verify = mock.fn(async () => CLAIMS);
        const req = request("Bearer abc.def.ghi");
        const next = mock.fn();

        await createAuthenticate({ verify })(req, {}, next);

        assert.equal(verify.mock.calls[0].arguments[0], "abc.def.ghi");
        assert.deepEqual(req.user, CLAIMS);
        assert.equal(next.mock.callCount(), 1);
    });

    for (const [label, header] of [
        ["no header", undefined],
        ["another scheme", "Basic dXNlcjpwYXNz"],
        ["an empty token", "Bearer "],
    ]) {
        it(`answers 401 with ${label}, without verifying anything`, async () => {
            const verify = mock.fn();
            await assert.rejects(createAuthenticate({ verify })(request(header), {}, mock.fn()), (err) => err.status === 401);
            assert.equal(verify.mock.callCount(), 0);
        });
    }

    it("lets the error of the verification through (expired, forged, revoked token, Redis down)", async () => {
        const verify = async () => {
            throw AppError.unauthorized("Invalid or expired token");
        };
        const next = mock.fn();
        await assert.rejects(createAuthenticate({ verify })(request("Bearer x"), {}, next), (err) => err.status === 401);
        assert.equal(next.mock.callCount(), 0);
    });
});
