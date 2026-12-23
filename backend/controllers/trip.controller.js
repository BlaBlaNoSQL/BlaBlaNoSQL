import { tripService } from "../services/trip.service.js";

/**
 * HTTP side of the trip routes; body, params and query are already validated.
 * @param {typeof tripService} [service] Replaced in tests
 */
export function createTripController(service = tripService) {
    return {
        /** @type {import("express").RequestHandler} */
        async publish(req, res) {
            res.status(201).json(await service.publish(req.user.sub, req.body));
        },

        /** @type {import("express").RequestHandler} */
        async getById(req, res) {
            res.json(await service.getById(req.params.id));
        },

        /** @type {import("express").RequestHandler} */
        async update(req, res) {
            res.json(await service.update(req.params.id, req.body));
        },

        /** @type {import("express").RequestHandler} */
        async remove(req, res) {
            await service.remove(req.params.id);
            res.status(204).end();
        },

        /** @type {import("express").RequestHandler} */
        async listMine(req, res) {
            res.json(await service.listByDriver({ driverId: req.user.sub, ...req.pagination }));
        },

        /** @type {import("express").RequestHandler} */
        async search(req, res) {
            res.json({ items: await service.search(req.query) });
        },
    };
}

export const tripController = createTripController();
