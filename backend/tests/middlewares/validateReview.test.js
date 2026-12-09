import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    COMMENT_MAX_LENGTH,
    validateCreateReview,
    validateListUserReviews,
    validateUuidParam,
} from "../../middlewares/validateReview.js";
import { AppError } from "../../utils/AppError.js";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

describe("validateCreateReview", () => {
    it("accepts a valid review, trims comment and strips unknown fields", () => {
        const req = {
            params: { id: TRIP_ID },
            body: { targetUserId: USER_ID, rating: 5, comment: "  Super trajet ! ", extra: "ignored" },
        };
        let nextCalled = false;

        validateCreateReview(req, {}, () => {
            nextCalled = true;
        });

        assert.equal(nextCalled, true);
        assert.deepEqual(req.body, { targetUserId: USER_ID, rating: 5, comment: "Super trajet !" });
    });

    it("normalizes missing or blank comment to null", () => {
        for (const comment of [undefined, null, "   "]) {
            const req = { params: { id: TRIP_ID }, body: { targetUserId: USER_ID, rating: 4, comment } };
            validateCreateReview(req, {}, () => {});
            assert.equal(req.body.comment, null);
        }
    });

    it("rejects invalid trip id, targetUserId, rating and overly long comment with 400", () => {
        const req = {
            params: { id: "bad-trip" },
            body: { targetUserId: "bad-user", rating: 6, comment: "a".repeat(COMMENT_MAX_LENGTH + 1) },
        };

        assert.throws(
            () => validateCreateReview(req, {}, () => {}),
            (err) =>
                err instanceof AppError &&
                err.status === 400 &&
                err.code === "VALIDATION_ERROR" &&
                err.details.map((d) => d.field).join(",") === "id,targetUserId,rating,comment",
        );
    });

    for (const invalidRating of [0, 6, 3.5, "4", null]) {
        it(`rejects invalid rating ${JSON.stringify(invalidRating)}`, () => {
            const req = { params: { id: TRIP_ID }, body: { targetUserId: USER_ID, rating: invalidRating } };
            assert.throws(
                () => validateCreateReview(req, {}, () => {}),
                (err) => err instanceof AppError && err.status === 400 && err.details[0].field === "rating",
            );
        });
    }
});

describe("validateUuidParam & validateListUserReviews", () => {
    it("accepts a valid user UUID and pagination params", () => {
        const req = { params: { id: USER_ID }, query: { limit: "10", cursor: "00ab12" } };
        let nextCalled = false;

        validateListUserReviews(req, {}, () => {
            nextCalled = true;
        });

        assert.equal(nextCalled, true);
        assert.deepEqual(req.pagination, { limit: 10, cursor: "00ab12" });
    });

    it("rejects an invalid UUID with 400", () => {
        assert.throws(
            () => validateUuidParam({ params: { id: "not-a-uuid" } }, {}, () => {}),
            (err) => err instanceof AppError && err.status === 400 && err.details[0].field === "id",
        );
    });
});
