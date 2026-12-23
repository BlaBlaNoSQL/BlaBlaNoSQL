import { Router } from "express";
import { tripController } from "../controllers/trip.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { isOwner } from "../middlewares/isOwner.js";
import {
    validateListMyTrips,
    validatePublishTrip,
    validateSearchTrips,
    validateTripId,
    validateUpdateTrip,
} from "../middlewares/validateTrip.js";
import { tripService } from "../services/trip.service.js";

// getById answers 404 TRIP_NOT_FOUND itself, before isOwner would answer its generic 404
const isTripOwner = isOwner(async (req) => (await tripService.getById(req.params.id)).driverId);
/** DELETE only (docs/securite/jwt.md): an admin skips the ownership check, see isOwner.js. */
const isTripOwnerOrAdmin = (req, res, next) => (req.user?.role === "admin" ? next() : isTripOwner(req, res, next));

// Access column of docs/securite/jwt.md: a driver publishes and changes their own trips, an admin may delete any trip,
// search and detail are public.
// Fixed paths (/search) come before /:id, or Express would read "search" as an id.
export const tripRoutes = Router();

tripRoutes.post("/", authenticate, authorize("conducteur"), validatePublishTrip, tripController.publish);
tripRoutes.get("/search", validateSearchTrips, tripController.search);
tripRoutes.get("/:id", validateTripId, tripController.getById);
tripRoutes.put("/:id", authenticate, authorize("conducteur"), validateUpdateTrip, isTripOwner, tripController.update);
tripRoutes.delete(
    "/:id",
    authenticate,
    authorize("conducteur", "admin"),
    validateTripId,
    isTripOwnerOrAdmin,
    tripController.remove,
);

/** Mounted under /api/users. */
export const userTripRoutes = Router();

userTripRoutes.get("/me/trips", authenticate, authorize("conducteur"), validateListMyTrips, tripController.listMine);
