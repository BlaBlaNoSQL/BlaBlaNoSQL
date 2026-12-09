import * as reviewsService from "../services/reviews.service.js";
import { useApiData } from "./useApiData.js";
import { useAuth } from "./useAuth.js";

/**
 * Average rating of a person.
 * @param {string} userId
 */
export function useUserRating(userId) {
    return useApiData((signal) => reviewsService.getUserRating(userId, { signal }), `rating|${userId}`);
}

/**
 * Reviews received by a person, most recent first.
 * @param {string} userId
 */
export function useUserReviews(userId) {
    return useApiData((signal) => reviewsService.getUserReviews(userId, { signal }), `reviews|${userId}`);
}

/**
 * Which of these people the person logged in has already reviewed, and for which trip (see getReviewsWrittenBy()).
 * Nothing is read while the list is empty.
 * @param {string[]} targetUserIds
 */
export function useReviewsWrittenByMe(targetUserIds) {
    const { user } = useAuth();
    const targets = [...new Set(targetUserIds)].sort();
    return useApiData(
        (signal) =>
            targets.length === 0 || !user
                ? Promise.resolve({ reviewed: new Set(), unread: new Set() })
                : reviewsService.getReviewsWrittenBy(user.id, targets, { signal }),
        `written|${user?.id}|${targets.join(",")}`,
    );
}
