import express from "express";
import { errorHandler, notFoundHandler } from "./middlewares/errorHandler.js";
import cors from "cors";
import express from "express";
import { connectDatabases } from "./config/database.js";
import { errorHandler } from "./middlewares/errorHandler.js";
import { AppError } from "./utils/AppError.js";

export const app = express();

app.disable("x-powered-by");
// Only the React front may call the API from a browser; no CORS_ORIGIN means no cross-origin access at all
app.use(cors({ origin: process.env.CORS_ORIGIN ?? false }));
app.use(express.json());

// Resource routers are mounted here: app.use("/api/trips", tripRoutes);

app.use(notFoundHandler);
app.use(() => {
    throw new AppError(404, "NOT_FOUND", "Route not found");
});
app.use(errorHandler);

// Listen only when run directly (npm start), not when imported by tests
if (import.meta.main) {
    await connectDatabases();
    const port = process.env.PORT ?? 3000;
    app.listen(port, () => console.info(`API listening on port ${port}`));
}
