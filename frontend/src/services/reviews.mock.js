import { ApiError } from "./apiClient.js";
import { COMMENT_MAX_LENGTH } from "./reviews.service.js";
import { copy, findTrip, isParticipant, newId, people, ratingOf, reviews, userOf, wait } from "./trips.mock.js";

/**
 * FAKE review service, used instead of the API when VITE_USE_MOCK_TRIPS=true (see reviews.service.js). It answers with
 * the bodies and the errors of the contract (docs/api/api-rest.md, "Avis"); the demo reviews are in trips.mock.js.
 * In memory only. Never meant for production.
 */

/** @param {string} userId */
function checkUser(userId) {
    if (!people.has(userId)) throw new ApiError("USER_NOT_FOUND", "No user with this id", 404);
}

/** @param {string} userId */
export async function getUserRating(userId) {
    await wait();
    checkUser(userId);
    return { userId, ...ratingOf(userId) };
}

/** @param {string} userId */
export async function getUserReviews(userId) {
    await wait();
    checkUser(userId);
    const items = reviews
        .filter((review) => review.targetUserId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        // The contract leaves `targetUserId` out of the list: it is the person asked for
        .map(({ id, tripId, authorId, authorRole, rating, comment, createdAt }) =>
            copy({ id, tripId, authorId, authorRole, rating, comment, createdAt }),
        );
    return { items, pagination: { page: 1, total: items.length } };
}

/**
 * @param {string} token
 * @param {string} tripId
 * @param {{ targetUserId: string, rating: number, comment?: string }} body Body of `POST /trips/:id/reviews`
 */
export async function createReview(token, tripId, { targetUserId, rating, comment }) {
    await wait();
    const user = await userOf(token);
    const trip = findTrip(tripId);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        throw new ApiError("VALIDATION_ERROR", "rating must be a whole number from 1 to 5", 400);
    }
    if (comment !== undefined && (typeof comment !== "string" || comment.length > COMMENT_MAX_LENGTH)) {
        throw new ApiError("VALIDATION_ERROR", "comment is too long", 400);
    }
    if (targetUserId === user.id) throw new ApiError("VALIDATION_ERROR", "One cannot review oneself", 400);
    if (!isParticipant(user.id, trip)) throw new ApiError("FORBIDDEN", "Only the participants of the trip", 403);
    if (!isParticipant(targetUserId, trip)) {
        throw new ApiError("VALIDATION_ERROR", "The person reviewed did not take part in the trip", 400);
    }
    const already = reviews.some(
        (review) => review.tripId === tripId && review.authorId === user.id && review.targetUserId === targetUserId,
    );
    if (already) throw new ApiError("ALREADY_REVIEWED", "This person was already reviewed for this trip", 409);

    const review = {
        id: newId("review"),
        tripId,
        authorId: user.id,
        targetUserId,
        authorRole: trip.driverId === user.id ? "conducteur" : "passager",
        rating,
        comment: comment ?? null,
        createdAt: new Date().toISOString(),
    };
    reviews.push(review);
    return copy(review);
}
