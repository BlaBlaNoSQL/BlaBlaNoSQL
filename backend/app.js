import cors from "cors";
import express from "express";
import { connectDatabases } from "./config/database.js";
import { errorHandler, notFoundHandler } from "./middlewares/errorHandler.js";
import { authRoutes } from "./routes/auth.routes.js";
import { bookingByIdRoutes, bookingRoutes, userBookingRoutes } from "./routes/booking.routes.js";
import { healthRoutes } from "./routes/health.routes.js";
import { positionRoutes } from "./routes/position.routes.js";
import { tripReviewRoutes, userReviewRoutes } from "./routes/review.routes.js";
import { tripRoutes, userTripRoutes } from "./routes/trip.routes.js";

export const app = express();

app.disable("x-powered-by");
// req.ip feeds the login limit: trust X-Forwarded-For from a local reverse proxy only, never from any client
app.set("trust proxy", "loopback");
// Only the React front may call the API from a browser; no CORS_ORIGIN means no cross-origin access at all.
// credentials: the front sends its requests with credentials: "include" (refresh cookie, docs/securite/jwt.md);
// without this header the browser blocks them, the login included. Safe because the origin is explicit, never "*".
app.use(cors({ origin: process.env.CORS_ORIGIN ?? false, credentials: true }));
app.use(express.json());

app.use("/api/auth", authRoutes);
app.use("/api/health", healthRoutes);
app.use("/api/trips", bookingRoutes);
app.use("/api/trips", positionRoutes);
app.use("/api/trips", tripReviewRoutes);
app.use("/api/users", userBookingRoutes);
app.use("/api/users", userTripRoutes);
app.use("/api/users", userReviewRoutes);
app.use("/api/bookings", bookingByIdRoutes);
app.use("/api/trips", tripRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

// Listen only when run directly (npm start), not when imported by tests
if (import.meta.main) {
    await connectDatabases();
    const port = process.env.PORT ?? 3000;
    app.listen(port, () => console.info(`API listening on port ${port}`));
}
