import { positionService } from "../services/position.service.js";

/**
 * HTTP side of the position routes; params, body and query are already validated, the rights already checked.
 * The live stream has its own controller (positionStream.controller.js).
 * @param {typeof positionService} [service] Replaced in tests
 */
export function createPositionController(service = positionService) {
    return {
        /** @type {import("express").RequestHandler} */
        async record(req, res) {
            res.status(201).json(await service.record(req.params.id, req.body));
        },

        /** @type {import("express").RequestHandler} */
        async current(req, res) {
            res.json(await service.getCurrent(req.params.id));
        },

        /** @type {import("express").RequestHandler} */
        async history(req, res) {
            res.json({ items: await service.getHistory(req.params.id, req.query) });
        },
    };
}

export const positionController = createPositionController();
