import { randomUUID } from "node:crypto";
import { reviewModel } from "../models/review.model.js";
import { tripEventModel } from "../models/tripEvent.model.js";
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
 * Reviews between the driver and the passengers of a trip (docs/api/api-rest.md "Évaluations", docs/bases/requetes.md
 * Q17 to Q19). The review row of a trip is a lightweight transaction: one review per author, target and trip. The copy
 * per user and the rating counter follow; the counter is never sent twice (a replay of a counter update counts twice).
 * @param {{ reviews?: typeof reviewModel, users?: typeof userModel, events?: typeof tripEventModel,
 *   newId?: () => string, now?: () => Date }} [deps] Replaced in tests
 */
export function createReviewService({
    reviews = reviewModel,
    users = userModel,
    events = tripEventModel,
    newId = randomUUID,
    now = () => new Date(),
} = {}) {
    /**
     * Checks that the trip is done and that both users took part in it.
     * @returns {Promise<"driver" | "passenger">} the role of the author
     */
    async function roleOfAuthor({ tripId, authorId, targetUserId }) {
        const trip = await reviews.findTrip(tripId);
        if (!trip) throw AppError.notFound("Trip not found", "TRIP_NOT_FOUND");
        if (trip.status !== "done") throw AppError.conflict("You can review only once the trip is done", "TRIP_NOT_DONE");

        // Booking statuses read only for the users who are not the driver, in parallel
        const passengers = [authorId, targetUserId].filter((id) => id !== trip.driverId);
        const statuses = new Map(
            await Promise.all(passengers.map(async (id) => [id, await reviews.findBookingStatus(tripId, id)])),
        );
        const roleOf = (id) => {
            if (id === trip.driverId) return "driver";
            return statuses.get(id) === "confirmed" ? "passenger" : null;
        };
        const authorRole = roleOf(authorId);
        if (!authorRole) throw AppError.forbidden("You did not take part in this trip");
        if (!roleOf(targetUserId)) throw AppError.forbidden("This user did not take part in this trip");
        return authorRole;
    }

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
            if (stored) throw AppError.conflict("You already reviewed this user for this trip", "ALREADY_REVIEWED");
        }
        throw AppError.serviceUnavailable();
    }

    /**
     * Q17 step 3: the rating counter, sent once. A failure, certain or in doubt, does not fail the request: the review
     * is written, and the counter is recomputed from reviews_by_user. No event then: the rating it would carry is wrong.
     * @returns {Promise<boolean>} true when the counter is updated
     */
    async function countRating({ reviewId, targetUserId, rating }) {
        try {
            await reviews.addRating(targetUserId, rating);
            return true;
        } catch (err) {
            const what = `review ${reviewId}, user ${targetUserId}, rating ${rating}`;
            console.error(
                isUnknownOutcome(err)
                    ? `Rating counter in doubt: ${what}; to recompute from reviews_by_user:`
                    : `Rating not counted: ${what}; to recompute from reviews_by_user:`,
                err,
            );
            return false;
        }
    }

    /** Publishes review.created with the new rating of the target; a failure of the read only skips the event. */
    async function publishRating({ reviewId, targetUserId }) {
        let rating;
        try {
            // LOCAL_QUORUM: the count must include this review, the consumer ignores a count it already has
            rating = await reviews.findRating(targetUserId, { quorum: true });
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
         *   author or the target did not take part in the trip, 503 when Cassandra is down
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
                const authorRole = await roleOfAuthor(ids);
                const review = { reviewId: newId(), ...ids, authorRole, rating, comment: comment ?? null, createdAt: now() };
                await insertOnce(review);
                // Known limit: if this copy fails, the request ends in 503 and a retry by the client gets 409
                // ALREADY_REVIEWED, while reviews_by_user lacks the review (to be rewritten from reviews_by_trip)
                await reviews.writeUserReview(review);
                if (await countRating(review)) await publishRating(review);
                const { reviewId, createdAt } = review;
                return { id: reviewId, ...ids, authorRole, rating, comment: review.comment, createdAt };
            });
        },

        /**
         * GET /users/:id/rating (Q19).
         * @param {{ userId: string }} request Already validated
         * @returns {Promise<{ userId: string, average: number | null, count: number }>}
         * @throws {AppError} 404 USER_NOT_FOUND, 503
         */
        async getRating({ userId }) {
            const id = userId.toLowerCase();
            return withCassandra(async () => {
                await checkUser(id);
                const { sum, count } = await reviews.findRating(id);
                return { userId: id, average: average(sum, count), count };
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
