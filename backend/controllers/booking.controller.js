import { bookingService } from "../services/booking.service.js";

/**
 * HTTP side of booking routes; params and body are already validated and whitelisted.
 * @param {typeof bookingService} [service] Replaced in tests
 */
export function createBookingController(service = bookingService) {
    return {
        /** @type {import("express").RequestHandler} */
        async create(req, res) {
            const booking = await service.book({
                tripId: req.params.id,
                userId: req.user.sub,
                seats: req.body.seats,
            });
            res.status(201).json(booking);
        },

        /** @type {import("express").RequestHandler} */
        async cancel(req, res) {
            await service.cancel({ bookingId: req.params.id, userId: req.user.sub });
            res.status(204).end();
        },

        /** @type {import("express").RequestHandler} */
        async listMine(req, res) {
            const result = await service.listByUser({
                userId: req.user.sub,
                ...req.pagination,
            });
            res.json(result);
        },
    };
}

export const bookingController = createBookingController();
