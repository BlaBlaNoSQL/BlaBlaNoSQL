import { positionService } from "../services/position.service.js";
import { AppError } from "../utils/AppError.js";

/**
 * Restricts a route to the participants of the trip `:id`: its driver and its confirmed passengers
 * (docs/securite/jwt.md). Must run after `authenticate` and the validation of `:id`.
 * 401 without a user, 404 TRIP_NOT_FOUND, 403 for anyone else. No admin bypass.
 * @param {{ checkParticipant(tripId: string, userId: string): Promise<void> }} [service] Replaced in tests
 * @returns {import("express").RequestHandler}
 */
export function createIsTripParticipant(service = positionService) {
    return async (req, res, next) => {
        if (!req.user) throw AppError.unauthorized();
        await service.checkParticipant(req.params.id, req.user.sub);
        next();
    };
}

export const isTripParticipant = createIsTripParticipant();
