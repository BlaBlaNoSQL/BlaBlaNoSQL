import { request } from "./apiClient.js";
import { USE_MOCK_TRIPS as USE_MOCK, bearer, invalid, isCount, isDate, isText, readItems } from "./responses.js";

/**
 * Calls of the review routes, as described in docs/api/api-rest.md ("Avis", contract of v0.4): `POST /trips/:id/reviews`,
 * `GET /users/:id/reviews` and `GET /users/:id/rating`. This file is the only one that knows the shape of their bodies.
 *
 * Gaps of the contract, to settle with the API team (until then, nothing is invented here):
 * - no route says which trips the person logged in has already reviewed: it is found in the reviews received by the
 *   other person (`GET /users/:id/reviews`, where `authorId` is the person logged in), first page only;
 * - a review gives `authorId` and `authorRole`, without the author's name: the screens say "un passager" or
 *   "un conducteur";
 * - the maximum length of `comment` is not given ("texte borné"): the form stops at COMMENT_MAX_LENGTH;
 * - the contract does not say from when a trip can be rated: the screens offer it once the trip is over and not
 *   cancelled (tripStatus.js, hasTakenPlace).
 */

/** Longest comment the form sends. To confirm with the API team, which only says the text is bounded. */
export const COMMENT_MAX_LENGTH = 500;

/**
 * @typedef {object} Rating
 * @property {number | null} average Between 1 and 5, null when nobody has rated the person yet
 * @property {number} count Number of reviews received
 */

/**
 * @typedef {object} Review
 * @property {string} id
 * @property {string} tripId
 * @property {string} authorId
 * @property {"passager" | "conducteur"} authorRole Role of the author on that trip
 * @property {number} rating Whole number from 1 to 5
 * @property {string | null} comment
 * @property {string} createdAt ISO 8601
 */

/** @returns {Promise<typeof import("./reviews.mock.js")>} The fake service, imported only when asked for */
function loadMock() {
    return import("./reviews.mock.js");
}

/** @param {unknown} value @returns {boolean} */
const isStars = (value) => Number.isInteger(value) && value >= 1 && value <= 5;

/**
 * @param {any} body
 * @returns {Review}
 */
function toReview(body) {
    const { id, tripId, authorId, authorRole, rating, comment, createdAt } = body ?? {};
    const valid = [id, tripId, authorId, authorRole].every(isText) && isStars(rating) && isDate(createdAt);
    if (!valid) throw invalid("a review");
    return { id, tripId, authorId, authorRole, rating, comment: isText(comment) ? comment : null, createdAt };
}

/**
 * Average rating of a person. Public.
 * @param {string} userId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Rating>}
 * @throws {ApiError} 404 `USER_NOT_FOUND`
 */
export async function getUserRating(userId, { signal } = {}) {
    const body = USE_MOCK
        ? await (await loadMock()).getUserRating(userId)
        : await request(`/users/${encodeURIComponent(userId)}/rating`, { signal });
    const { average, count } = body ?? {};
    const valid = isCount(count) && (count === 0 ? average === null : Number.isFinite(average));
    if (!valid) throw invalid("a rating");
    return { average: count === 0 ? null : average, count };
}

/**
 * Reviews received by a person, most recent first. Public.
 * @param {string} userId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Review[]>}
 * @throws {ApiError} 404 `USER_NOT_FOUND`
 */
export async function getUserReviews(userId, { signal } = {}) {
    const body = USE_MOCK
        ? await (await loadMock()).getUserReviews(userId)
        : await request(`/users/${encodeURIComponent(userId)}/reviews`, { signal });
    return readItems(body).map(toReview);
}

/**
 * Which of these people the author has already reviewed, and for which trip.
 * shortcut: read from the reviews each person received (first page only), until the API gives the reviews written by
 * the person logged in (see the gaps at the top of this file).
 * @param {string} authorId The person logged in
 * @param {string[]} targetUserIds
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ reviewed: Set<string>, unread: Set<string> }>} `reviewed`: keys made by reviewKey(); `unread`: the
 *   people whose reviews could not be read, for whom nothing is known
 * @throws {ApiError} when none could be read, or the session has expired (401)
 */
export async function getReviewsWrittenBy(authorId, targetUserIds, { signal } = {}) {
    const targets = [...new Set(targetUserIds)];
    const results = await Promise.allSettled(targets.map((userId) => getUserReviews(userId, { signal })));
    const failures = results.filter((result) => result.status === "rejected").map((result) => result.reason);
    const expired = failures.find((error) => error?.status === 401);
    if (expired) throw expired;
    if (failures.length > 0 && failures.length === results.length) throw failures[0];

    const reviewed = new Set();
    const unread = new Set();
    results.forEach((result, index) => {
        if (result.status === "rejected") {
            unread.add(targets[index]);
            return;
        }
        for (const review of result.value) {
            if (review.authorId === authorId) reviewed.add(reviewKey(review.tripId, targets[index]));
        }
    });
    return { reviewed, unread };
}

/** @param {string} tripId @param {string} targetUserId @returns {string} Who was reviewed for which trip */
export const reviewKey = (tripId, targetUserId) => `${tripId}|${targetUserId}`;

/**
 * Rates another participant of a trip: its driver, or for the driver one of the passengers. Once per person and trip.
 * @param {string} token
 * @param {string} tripId
 * @param {{ targetUserId: string, rating: number, comment: string }} review `comment` empty when there is none
 * @returns {Promise<Review>}
 * @throws {ApiError} 400 (self-review or invalid field), 403 (not a participant), 404 `TRIP_NOT_FOUND`,
 *   409 `ALREADY_REVIEWED`
 */
export async function createReview(token, tripId, { targetUserId, rating, comment }) {
    const sent = { targetUserId, rating, ...(comment.trim() ? { comment: comment.trim() } : {}) };
    const body = USE_MOCK
        ? await (await loadMock()).createReview(token, tripId, sent)
        : await request(`/trips/${encodeURIComponent(tripId)}/reviews`, {
              method: "POST",
              headers: { ...bearer(token), "Content-Type": "application/json" },
              body: JSON.stringify(sent),
          });
    const { targetUserId: target, ...review } = body ?? {};
    if (target !== targetUserId) throw invalid("a review");
    return toReview(review);
}
