import { reviewService } from "../services/review.service.js";

/**
 * HTTP side of review routes; params, query and body are already validated.
 * @param {typeof reviewService} [service] Replaced in tests
 */
export function createReviewController(service = reviewService) {
    return {
        /** @type {import("express").RequestHandler} */
        async create(req, res) {
            const review = await service.create({
                tripId: req.params.id,
                authorId: req.user.sub,
                targetUserId: req.body.targetUserId,
                rating: req.body.rating,
                comment: req.body.comment,
            });
            res.status(201).json(review);
        },

        /** @type {import("express").RequestHandler} */
        async listByUser(req, res) {
            const result = await service.listByUser({
                userId: req.params.id,
                ...req.pagination,
            });
            res.json(result);
        },

        /** @type {import("express").RequestHandler} */
        async getRating(req, res) {
            res.json(await service.getRating({ userId: req.params.id, role: req.query.role }));
        },
    };
}

export const reviewController = createReviewController();
