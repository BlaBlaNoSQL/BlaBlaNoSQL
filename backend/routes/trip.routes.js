import { Router } from "express";
import { tripController } from "../controllers/trip.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { validatePublishTrip, validateSearchTrips, validateTripId } from "../middlewares/validateTrip.js";

// Access column of docs/securite/jwt.md: a driver publishes, search and detail are public.
// Fixed paths (/search) come before /:id, or Express would read "search" as an id.
export const tripRoutes = Router();

tripRoutes.post("/", authenticate, authorize("conducteur"), validatePublishTrip, tripController.publish);
tripRoutes.get("/search", validateSearchTrips, tripController.search);
tripRoutes.get("/:id", validateTripId, tripController.getById);
