import { Router } from "express";
import { bookingController } from "../controllers/booking.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { authorize } from "../middlewares/authorize.js";
import { validateCreateBooking, validateListMyBookings } from "../middlewares/validateBooking.js";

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

/**
 * User booking routes mounted under `/api/users`.
 * Access column of docs/securite/jwt.md: any authenticated user.
 */
export function createUserBookingRoutes({
    controller = bookingController,
    auth = authenticate,
    validate = validateListMyBookings,
} = {}) {
    const router = Router();
    router.get("/me/bookings", auth, validate, controller.listMine);
    return router;
}

export const bookingRoutes = createBookingRoutes();
export const userBookingRoutes = createUserBookingRoutes();
