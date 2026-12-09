import { healthService } from "../services/health.service.js";

export const healthController = {
    /** @type {import("express").RequestHandler} */
    async get(req, res) {
        res.json(await healthService.getHealth());
    },
};
