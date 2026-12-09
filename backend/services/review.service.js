import { randomUUID } from "node:crypto";
import { reviewModel } from "../models/review.model.js";
import { tripEventModel } from "../models/tripEvent.model.js";
import { tripModel } from "../models/trip.model.js";
import { tripParticipantModel } from "../models/tripParticipant.model.js";
import { userModel } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";
import { isUnknownOutcome, withCassandra } from "../utils/withCassandra.js";
import { writeThenPublish } from "../utils/writeThenPublish.js";

/** Sends of the review row (lightweight transaction) whose outcome stays unknown, before answering 503. */
export const MAX_SENDS = 3;

/**
 * Average rating, rounded to 2 decimals.
 * @param {number} sum
 * @param {number} count
 * @returns {number | null} null when there is no rating yet
 */
export function average(sum, count) {
    return count === 0 ? null : Math.round((sum / count) * 100) / 100;
}

/**
 * Reviews between the driver and the passengers of a trip, one about the other (docs/api/api-rest.md "Évaluations", docs/bases/requetes.md
 * Q17 to Q19). The review row of a trip is a lightweight transaction: one review per author, target and trip. The copy
 * per user and the rating counter follow; the counter is never sent twice (a replay of a counter update counts twice).
 * @param {{ reviews?: typeof reviewModel, trips?: typeof tripModel, participants?: typeof tripParticipantModel,
 *   users?: typeof userModel, events?: typeof tripEventModel, newId?: () => string, now?: () => Date }} [deps]
 *   Replaced in tests
 */
export function createReviewService({
    reviews = reviewModel,
    trips = tripModel,
    participants = tripParticipantModel,
    users = userModel,
    events = tripEventModel,
    newId = randomUUID,
    now = () => new Date(),
} = {}) {
    /**
     * Checks that the trip is done and that author and target are its driver and one of its passengers, one about the
     * other (a passenger never rates another passenger: decision of 09/12/2026, docs/decisions.md).
     * @returns {Promise<{ authorRole: "driver" | "passenger", targetRole: "driver" | "passenger" }>}
     */
    async function rolesOnTrip({ tripId, authorId, targetUserId }) {
        const trip = await trips.findById(tripId);
        if (!trip) throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
        if (trip.status !== "done") throw AppError.conflict("You can review only once the trip is done", "TRIP_NOT_DONE");

        const isPassenger = async (id) => (await participants.findBookingStatus(tripId, id)) === "confirmed";
        if (authorId === trip.driverId) {
            if (!(await isPassenger(targetUserId))) throw notCounterpart();
            return { authorRole: "driver", targetRole: "passenger" };
        }
        if (!(await isPassenger(authorId))) throw AppError.forbidden("You did not take part in this trip");
        if (targetUserId !== trip.driverId) throw notCounterpart();
        return { authorRole: "passenger", targetRole: "driver" };
    }

    const notCounterpart = () =>
        AppError.forbidden("You can only review the driver of this trip, or one of its passengers if you drove it");

    /**
     * Q17 step 1: the review row, IF NOT EXISTS. A send in doubt is settled by a SERIAL read: ours, go on; another
     * review, 409; absent, send it again. Still in doubt after MAX_SENDS: 503, nothing else is written.
     */
    async function insertOnce(review) {
        for (let send = 1; send <= MAX_SENDS; send++) {
            let stored;
            try {
                const { applied, existing } = await reviews.insertTripReview(review);
                stored = applied ? review : existing;
            } catch (err) {
                if (!isUnknownOutcome(err)) throw err;
                stored = await reviews.findTripReview(review.tripId, review.authorId, review.targetUserId);
            }
            if (stored?.reviewId === review.reviewId) return;
            if (stored) {
                // Same author, target and trip: a former request whose copy may have failed. Rewriting the copy (same
                // review_id and created_at) repairs the list of the target without a duplicate
                await reviews.writeUserReview(stored);
                throw AppError.conflict("You already reviewed this user for this trip", "ALREADY_REVIEWED");
            }
        }
        throw AppError.serviceUnavailable();
    }

    /**
     * Q17 step 3: the rating counter, sent once. A failure, certain or in doubt, does not fail the request: the review
     * is written, and the counter is recomputed from reviews_by_user. No event then: the rating it would carry is wrong.
     * @returns {Promise<boolean>} true when the counter is updated
     */
    async function countRating({ reviewId, targetUserId, rating }, targetRole) {
        try {
            await reviews.addRating(targetUserId, targetRole, rating);
            return true;
        } catch (err) {
            const what = `review ${reviewId}, user ${targetUserId} as ${targetRole}, rating ${rating}`;
            console.error(
                isUnknownOutcome(err)
                    ? `Rating counter in doubt: ${what}; to recompute from reviews_by_user:`
                    : `Rating not counted: ${what}; to recompute from reviews_by_user:`,
                err,
            );
            return false;
        }
    }

    /**
     * Publishes review.created with the new driver rating of the target (the only rating trips_search and
     * drivers:rating use); a failure of the read only skips the event.
     */
    async function publishRating({ reviewId, targetUserId }) {
        let rating;
        try {
            // LOCAL_QUORUM: the count must include this review, the consumer ignores a count it already has
            rating = await reviews.findRating(targetUserId, "driver", { quorum: true });
        } catch (err) {
            console.error(`Review ${reviewId}: rating of user ${targetUserId} not read, review.created not published:`, err);
            return;
        }
        await writeThenPublish(
            "review.created",
            async () => rating,
            ({ sum, count }) => ({
                type: "review.created",
                id: reviewId,
                occurredAt: now(),
                payload: { targetUserId, rating: average(sum, count), ratingCount: count },
            }),
            { events },
        );
    }

    /** 404 USER_NOT_FOUND when the user has no profile. */
    async function checkUser(userId) {
        if (!(await users.findById(userId))) throw AppError.notFound("User not found", "USER_NOT_FOUND");
    }

    return {
        /**
         * POST /trips/:id/reviews (Q17).
         * @param {{ tripId: string, authorId: string, targetUserId: string, rating: number, comment?: string }} request
         *   Already validated: ids are uuids (any case), rating an integer from 1 to 5
         * @throws {AppError} 400 on oneself, 404 TRIP_NOT_FOUND, 409 TRIP_NOT_DONE or ALREADY_REVIEWED, 403 when the
         *   author did not take part in the trip or the target is not his counterpart (driver ↔ passenger), 503
         */
        async create({ tripId, authorId, targetUserId, rating, comment }) {
            // Lowercase, as the driver writes ids: the key of the review and the events depend on it
            const ids = {
                tripId: tripId.toLowerCase(),
                authorId: authorId.toLowerCase(),
                targetUserId: targetUserId.toLowerCase(),
            };
            if (ids.authorId === ids.targetUserId) throw AppError.validation("You cannot review yourself");
            return withCassandra(async () => {
                const { authorRole, targetRole } = await rolesOnTrip(ids);
                const review = { reviewId: newId(), ...ids, authorRole, rating, comment: comment ?? null, createdAt: now() };
                await insertOnce(review);
                // Idempotent copy, retried by the driver. If it still fails: 503, and the next try of the client repairs
                // it before its 409 (insertOnce). The counter then lacks this review: known limit, issue #122
                await reviews.writeUserReview(review);
                if ((await countRating(review, targetRole)) && targetRole === "driver") await publishRating(review);
                const { reviewId, createdAt } = review;
                return { id: reviewId, ...ids, authorRole, rating, comment: review.comment, createdAt };
            });
        },

        /**
         * GET /users/:id/rating (Q19): the rating of a user as a driver (default) or as a passenger.
         * @param {{ userId: string, role?: "driver" | "passenger" }} request Already validated
         * @returns {Promise<{ userId: string, role: string, average: number | null, count: number }>}
         * @throws {AppError} 404 USER_NOT_FOUND, 503
         */
        async getRating({ userId, role = "driver" }) {
            const id = userId.toLowerCase();
            return withCassandra(async () => {
                await checkUser(id);
                const { sum, count } = await reviews.findRating(id, role);
                return { userId: id, role, average: average(sum, count), count };
            });
        },

        /**
         * GET /users/:id/reviews (Q18), most recent first.
         * @param {{ userId: string, limit?: number, cursor?: string }} request Already validated
         * @throws {AppError} 404 USER_NOT_FOUND, 503
         */
        async listByUser({ userId, limit = 20, cursor } = {}) {
            const id = userId.toLowerCase();
            return withCassandra(async () => {
                await checkUser(id);
                const { items, nextCursor } = await reviews.findByUser(id, { limit, cursor });
                return {
                    items: items.map((review) => ({ ...review, createdAt: review.createdAt.toISOString() })),
                    pagination: { limit, nextCursor: items.length === 0 ? null : nextCursor },
                };
            });
        },
    };
}

export const reviewService = createReviewService();
