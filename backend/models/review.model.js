import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { isUuid } from "../utils/isUuid.js";

const { consistencies, Long, Uuid } = cassandra.types;

/** Plain reads and writes (docs/bases/cassandra.md, "Cohérence"). */
const READ = { prepare: true, consistency: consistencies.localQuorum };
const WRITE = READ;
/** Lightweight transactions (Q17: SERIAL + LOCAL_QUORUM). */
const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };
/** Read that settles a lightweight transaction left in doubt by a timeout. */
/** Public reads of Q18 and Q19: a rating or a list a few seconds late misleads nobody (docs/bases/requetes.md). */
const PUBLIC_READ = { prepare: true, consistency: consistencies.localOne };
const SERIAL_READ = { prepare: true, consistency: consistencies.serial };
/**
 * Counter increments are not idempotent: a replayed increment counts twice. The driver must never retry it or send it
 * again speculatively, so it is never marked isIdempotent (false is the driver default, written here on purpose).
 */
const COUNTER_WRITE = { ...WRITE, isIdempotent: false };

const SELECT_TRIP = "SELECT driver_id, status FROM trips WHERE trip_id = ?";
const SELECT_BOOKING_STATUS = "SELECT status FROM bookings_by_trip WHERE trip_id = ? AND user_id = ?";

const INSERT_TRIP_REVIEW =
    "INSERT INTO reviews_by_trip (trip_id, author_id, target_id, review_id, author_role, rating, comment, created_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?) IF NOT EXISTS";
const SELECT_TRIP_REVIEW =
    "SELECT trip_id, author_id, target_id, review_id, author_role, rating, comment, created_at FROM reviews_by_trip " +
    "WHERE trip_id = ? AND author_id = ? AND target_id = ?";
const WRITE_USER_REVIEW =
    "INSERT INTO reviews_by_user (target_user_id, created_at, review_id, trip_id, author_id, author_role, rating, comment) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
const SELECT_REVIEWS_BY_USER =
    "SELECT review_id, trip_id, author_id, author_role, rating, comment, created_at FROM reviews_by_user WHERE target_user_id = ?";

const ADD_RATING = "UPDATE user_rating SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE user_id = ?";
const SELECT_RATING = "SELECT rating_sum, rating_count FROM user_rating WHERE user_id = ?";

const AUTHOR_ROLES = new Set(["driver", "passenger"]);

/**
 * @typedef {{ reviewId: string, tripId: string, authorId: string, targetUserId: string, authorRole: "driver" | "passenger",
 *   rating: number, comment: string | null, createdAt: Date }} Review
 *   targetUserId is the column target_id in reviews_by_trip, target_user_id in reviews_by_user
 * @typedef {{ id: string, tripId: string, authorId: string, authorRole: string, rating: number, comment: string | null,
 *   createdAt: Date }} UserReview A review in the list of the user who received it (Q18)
 */

/** Every id must be a uuid, checked by the caller: anything else is a bug, reported before any read or write. */
function uuid(value, name) {
    if (!isUuid(value)) throw new Error(`reviewModel expects ${name} to be a uuid`);
    return Uuid.fromString(value);
}

/** A rating must be an integer from 1 to 5, checked by the caller: anything else would skew the average. */
function ratingValue(value) {
    if (!Number.isInteger(value) || value < 1 || value > 5) {
        throw new Error("reviewModel expects rating to be an integer from 1 to 5");
    }
    return value;
}

function authorRoleValue(value) {
    if (!AUTHOR_ROLES.has(value)) throw new Error("reviewModel expects authorRole to be 'driver' or 'passenger'");
    return value;
}

/** Parameters of a review, in the column order of INSERT_TRIP_REVIEW and WRITE_USER_REVIEW (after their keys). */
function reviewParams({ reviewId, tripId, authorId, targetUserId, authorRole, rating, comment, createdAt }) {
    return {
        trip: uuid(tripId, "tripId"),
        author: uuid(authorId, "authorId"),
        target: uuid(targetUserId, "targetUserId"),
        review: uuid(reviewId, "reviewId"),
        role: authorRoleValue(authorRole),
        rating: ratingValue(rating),
        comment: comment ?? null,
        createdAt,
    };
}

const toReview = (row) => ({
    reviewId: row.review_id.toString(),
    tripId: row.trip_id.toString(),
    authorId: row.author_id.toString(),
    targetUserId: row.target_id.toString(),
    authorRole: row.author_role,
    rating: row.rating,
    comment: row.comment ?? null,
    createdAt: row.created_at,
});

const toUserReview = (row) => ({
    id: row.review_id.toString(),
    tripId: row.trip_id.toString(),
    authorId: row.author_id.toString(),
    authorRole: row.author_role,
    rating: row.rating,
    comment: row.comment ?? null,
    createdAt: row.created_at,
});

/** A counter column comes back as a Long, or null when it was never incremented. */
const counter = (value) => (value == null ? 0 : value.toNumber());

/**
 * Reviews in Cassandra: one method per statement of Q17 (rate), Q18 (reviews received) and Q19 (average rating),
 * docs/bases/requetes.md. The right to rate and the order of the steps belong to review.service.js.
 * Cassandra errors propagate unchanged (the service turns an outage into 503 with withCassandra).
 * @param {() => import("cassandra-driver").Client | undefined} getClient Read at call time
 */
export function createReviewModel(getClient) {
    const execute = (query, params, options) => getClient().execute(query, params, options);

    return {
        /**
         * Q17: the driver and status of the trip, to check the right to rate.
         * @param {string} tripId
         * @returns {Promise<{ driverId: string, status: string } | null>}
         */
        async findTrip(tripId) {
            const row = (await execute(SELECT_TRIP, [uuid(tripId, "tripId")], READ)).first();
            return row ? { driverId: row.driver_id.toString(), status: row.status } : null;
        },

        /**
         * Q17: the status of the booking of a user on a trip, to check that he took part in it.
         * @param {string} tripId
         * @param {string} userId
         * @returns {Promise<string | null>} null when the user never booked this trip
         */
        async findBookingStatus(tripId, userId) {
            const params = [uuid(tripId, "tripId"), uuid(userId, "userId")];
            const row = (await execute(SELECT_BOOKING_STATUS, params, READ)).first();
            return row?.status ?? null;
        },

        /**
         * Q17: claims the review of an author for a target on a trip, once (IF NOT EXISTS).
         * @param {Review} review
         * @returns {Promise<{ applied: boolean, existing: Review | null }>} refused: the review already there
         */
        async insertTripReview(review) {
            const p = reviewParams(review);
            const result = await execute(
                INSERT_TRIP_REVIEW,
                [p.trip, p.author, p.target, p.review, p.role, p.rating, p.comment, p.createdAt],
                LWT,
            );
            const applied = result.wasApplied();
            const row = result.first();
            return { applied, existing: applied || row?.review_id == null ? null : toReview(row) };
        },

        /**
         * Q17: the review of an author for a target on a trip, in SERIAL: settles an insert left in doubt.
         * @param {string} tripId
         * @param {string} authorId
         * @param {string} targetUserId
         * @returns {Promise<Review | null>}
         */
        async findTripReview(tripId, authorId, targetUserId) {
            const params = [uuid(tripId, "tripId"), uuid(authorId, "authorId"), uuid(targetUserId, "targetUserId")];
            const row = (await execute(SELECT_TRIP_REVIEW, params, SERIAL_READ)).first();
            return row ? toReview(row) : null;
        },

        /**
         * Q18: the review in the list of the user who received it. A plain write, idempotent.
         * @param {Review} review
         */
        async writeUserReview(review) {
            const p = reviewParams(review);
            await execute(
                WRITE_USER_REVIEW,
                [p.target, p.createdAt, p.review, p.trip, p.author, p.role, p.rating, p.comment],
                WRITE,
            );
        },

        /**
         * Q19: adds a rating to the counters of a user, without a prior read. Never sent twice: it would count twice.
         * @param {string} userId
         * @param {number} rating
         */
        async addRating(userId, rating) {
            const params = [Long.fromNumber(ratingValue(rating)), uuid(userId, "userId")];
            await execute(ADD_RATING, params, COUNTER_WRITE);
        },

        /**
         * Q19: the sum and number of the ratings of a user (0 and 0 when he has none).
         * @param {string} userId
         * @param {{ quorum?: boolean }} [options] quorum: LOCAL_QUORUM, to read back one's own increment (the event)
         * @returns {Promise<{ sum: number, count: number }>}
         */
        async findRating(userId, { quorum = false } = {}) {
            const options = quorum ? READ : PUBLIC_READ;
            const row = (await execute(SELECT_RATING, [uuid(userId, "userId")], options)).first();
            return { sum: counter(row?.rating_sum), count: counter(row?.rating_count) };
        },

        /**
         * Q18: the reviews received by a user, most recent first, one page at a time (Cassandra pageState).
         * @param {string} userId
         * @param {{ limit?: number, cursor?: string }} [page]
         * @returns {Promise<{ items: UserReview[], nextCursor: string | null }>}
         */
        async findByUser(userId, { limit = 20, cursor } = {}) {
            const options = cursor
                ? { ...PUBLIC_READ, fetchSize: limit, pageState: cursor }
                : { ...PUBLIC_READ, fetchSize: limit };
            const result = await execute(SELECT_REVIEWS_BY_USER, [uuid(userId, "userId")], options);
            return { items: result.rows.map(toUserReview), nextCursor: result.pageState ?? null };
        },
    };
}

export const reviewModel = createReviewModel(() => cassandraClient);
