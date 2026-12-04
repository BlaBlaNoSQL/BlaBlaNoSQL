import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { validateLogin, validateRegister } from "../../middlewares/validateAuth.js";

const VALID = { email: "lea@example.com", password: "correct horse", firstName: "Léa", lastName: "Martin", role: "passager" };

/** Runs the middleware; returns the validation error, or null when next() was called. */
function run(middleware, body) {
    const req = { body };
    const next = mock.fn();
    try {
        middleware(req, {}, next);
    } catch (err) {
        return { err, req };
    }
    assert.equal(next.mock.callCount(), 1);
    return { err: null, req };
}

const invalidFields = (err) => err.details.map((detail) => detail.field);

describe("validateRegister", () => {
    it("accepts a valid body and drops unknown fields", () => {
        const { err, req } = run(validateRegister, { ...VALID, role: "conducteur", isAdmin: true, password_hash: "x" });
        assert.equal(err, null);
        assert.deepEqual(req.body, { ...VALID, role: "conducteur" });
    });

    it("refuses the admin role and any unknown role", () => {
        for (const role of ["admin", "Passager", undefined]) {
            const { err } = run(validateRegister, { ...VALID, role });
            assert.equal(err.status, 400);
            assert.deepEqual(invalidFields(err), ["role"]);
        }
    });

    it("lists every invalid field of an empty body", () => {
        const { err } = run(validateRegister, undefined);
        assert.equal(err.code, "VALIDATION_ERROR");
        assert.deepEqual(invalidFields(err), ["email", "password", "firstName", "lastName", "role"]);
    });

    it("refuses a malformed email, a non-string value and blank names", () => {
        const { err } = run(validateRegister, { ...VALID, email: "lea@", firstName: "   ", lastName: 42 });
        assert.deepEqual(invalidFields(err), ["email", "firstName", "lastName"]);
    });

    it("accepts a 72-byte password and refuses 73 bytes, counted in UTF-8", () => {
        assert.equal(run(validateRegister, { ...VALID, password: "a".repeat(72) }).err, null);
        assert.deepEqual(invalidFields(run(validateRegister, { ...VALID, password: "a".repeat(73) }).err), ["password"]);
        // 37 characters but 74 bytes: "é" takes 2 bytes
        assert.deepEqual(invalidFields(run(validateRegister, { ...VALID, password: "é".repeat(37) }).err), ["password"]);
    });

    it("refuses a password shorter than 8 characters", () => {
        assert.deepEqual(invalidFields(run(validateRegister, { ...VALID, password: "1234567" }).err), ["password"]);
    });
});

describe("validateLogin", () => {
    it("keeps only email and password", () => {
        const { err, req } = run(validateLogin, { email: "lea@example.com", password: "x", role: "admin" });
        assert.equal(err, null);
        assert.deepEqual(req.body, { email: "lea@example.com", password: "x" });
    });

    it("refuses a missing password or email", () => {
        assert.deepEqual(invalidFields(run(validateLogin, { email: "lea@example.com" }).err), ["password"]);
        assert.deepEqual(invalidFields(run(validateLogin, { password: "x" }).err), ["email"]);
    });
});
