import { Router } from "express";
import { positionController } from "../controllers/position.controller.js";
import { positionStreamController } from "../controllers/positionStream.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { isOwner } from "../middlewares/isOwner.js";
import { isTripParticipant } from "../middlewares/isTripParticipant.js";
import { closeAtTokenExpiry, limitStreams } from "../middlewares/streamGuard.js";
import { validatePositionRange, validateRecordPosition } from "../middlewares/validatePosition.js";
import { validateTripId } from "../middlewares/validateTrip.js";
import { positionService } from "../services/position.service.js";

// Access column of docs/securite/jwt.md: the driver of the trip records its positions (the simulator uses the driver's
// token), its participants read them. Mounted under /api/trips.
export const positionRoutes = Router();

const isTripDriver = isOwner((req) => positionService.getDriverId(req.params.id));

positionRoutes.post(
    "/:id/positions",
    authenticate,
    authorize("conducteur"),
    validateTripId,
    isTripDriver,
    validateRecordPosition,
    positionController.record,
);
positionRoutes.get("/:id/positions/current", authenticate, validateTripId, isTripParticipant, positionController.current);
positionRoutes.get(
    "/:id/positions/stream",
    authenticate,
    validateTripId,
    isTripParticipant,
    limitStreams(),
    closeAtTokenExpiry(),
    positionStreamController.stream,
);
positionRoutes.get(
    "/:id/positions",
    authenticate,
    validateTripId,
    validatePositionRange,
    isTripParticipant,
    positionController.history,
);
