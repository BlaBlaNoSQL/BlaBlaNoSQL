import { Router } from "express";
import { reviewController } from "../controllers/review.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { validateCreateReview, validateGetRating, validateListUserReviews } from "../middlewares/validateReview.js";

/**
 * Trip review routes mounted under `/api/trips`.
 * Access column of docs/securite/jwt.md: authenticated participant of the trip.
 */
export function createTripReviewRoutes({
    controller = reviewController,
    auth = authenticate,
    validate = validateCreateReview,
} = {}) {
    const router = Router();
    router.post("/:id/reviews", auth, validate, controller.create);
    return router;
}

/**
 * Public user review and rating routes mounted under `/api/users`.
 * Access column of docs/securite/jwt.md: public.
 */
export function createUserReviewRoutes({
    controller = reviewController,
    validateList = validateListUserReviews,
    validateRating = validateGetRating,
} = {}) {
    const router = Router();
    router.get("/:id/reviews", validateList, controller.listByUser);
    router.get("/:id/rating", validateRating, controller.getRating);
    return router;
}

export const tripReviewRoutes = createTripReviewRoutes();
export const userReviewRoutes = createUserReviewRoutes();
