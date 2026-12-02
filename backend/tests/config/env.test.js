import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { requireEnv } from "../../config/env.js";

describe("requireEnv", () => {
    it("returns the variable when it is set", () => {
        process.env.TEST_REQUIRE_ENV = "value";
        assert.equal(requireEnv("TEST_REQUIRE_ENV"), "value");
    });

    it("throws a clear message when the variable is missing or empty", () => {
        process.env.TEST_REQUIRE_ENV = "";
        assert.throws(() => requireEnv("TEST_REQUIRE_ENV"), /missing environment variable TEST_REQUIRE_ENV/);
        assert.throws(() => requireEnv("TEST_REQUIRE_ENV_UNSET"), /missing environment variable/);
    });
});
