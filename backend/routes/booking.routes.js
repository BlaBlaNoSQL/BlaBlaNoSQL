import { Router } from "express";
import { bookingController } from "../controllers/booking.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { validateCreateBooking } from "../middlewares/validateBooking.js";

/**
 * Booking routes mounted under `/api/trips`.
 * Access column of docs/securite/jwt.md: passager and conducteur (inherited via authorize("passager")).
 */
export function createBookingRoutes({
    controller = bookingController,
    auth = authenticate,
    allow = authorize("passager"),
    validate = validateCreateBooking,
} = {}) {
    const router = Router();
    router.post("/:id/bookings", auth, allow, validate, controller.create);
    return router;
}

export const bookingRoutes = createBookingRoutes();
