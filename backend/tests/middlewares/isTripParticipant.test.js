import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createIsTripParticipant } from "../../middlewares/isTripParticipant.js";
import { AppError } from "../../utils/AppError.js";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";

describe("isTripParticipant", () => {
    it("checks the trip of the URL for the user of the token, then calls next", async () => {
        const checkParticipant = mock.fn(async () => {});
        const next = mock.fn();
        await createIsTripParticipant({ checkParticipant })({ params: { id: TRIP_ID }, user: { sub: "u1" } }, {}, next);

        assert.deepEqual(checkParticipant.mock.calls[0].arguments, [TRIP_ID, "u1"]);
        assert.equal(next.mock.callCount(), 1);
    });

    it("answers 401 without an authenticated user, before any read", async () => {
        const checkParticipant = mock.fn(async () => {});
        await assert.rejects(
            createIsTripParticipant({ checkParticipant })({ params: { id: TRIP_ID } }, {}, () => {}),
            (err) => err.status === 401,
        );
        assert.equal(checkParticipant.mock.callCount(), 0);
    });

    it("lets the 403 or 404 of the check through, without calling next", async () => {
        const next = mock.fn();
        const checkParticipant = async () => Promise.reject(AppError.forbidden());
        await assert.rejects(
            createIsTripParticipant({ checkParticipant })({ params: { id: TRIP_ID }, user: { sub: "u1" } }, {}, next),
            (err) => err.status === 403,
        );
        assert.equal(next.mock.callCount(), 0);
    });
});
