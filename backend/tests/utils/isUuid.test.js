import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isUuid } from "../../utils/isUuid.js";

const UUID = "d0000000-0000-4000-8000-000000000001";

describe("isUuid", () => {
    for (const value of [UUID, UUID.toUpperCase(), "00000000-0000-0000-0000-000000000000"]) {
        it(`accepts ${value}`, () => {
            assert.equal(isUuid(value), true);
        });
    }

    for (const value of [
        "",
        "not-a-uuid",
        `${UUID}0`,
        UUID.slice(1),
        "d0000000-0000-4000-8000-00000000000z",
        "d00000000-000-4000-8000-000000000001",
        "d0000000000040008000000000000001",
        ` ${UUID}`,
        undefined,
        null,
        42,
        {},
    ]) {
        it(`rejects ${JSON.stringify(value)}`, () => {
            assert.equal(isUuid(value), false);
        });
    }
});
