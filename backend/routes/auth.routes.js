import { Router } from "express";
import { authController } from "../controllers/auth.controller.js";
import { authenticate } from "../middlewares/authenticate.js";
import { validateLogin, validateRegister } from "../middlewares/validateAuth.js";

// Access column of docs/securite/jwt.md: register, login and refresh public (refresh needs the cookie), me and logout
// for a logged-in user
export const authRoutes = Router();

authRoutes.post("/register", validateRegister, authController.register);
authRoutes.post("/login", validateLogin, authController.login);
authRoutes.post("/refresh", authController.refresh);
authRoutes.post("/logout", authenticate, authController.logout);
authRoutes.get("/me", authenticate, authController.me);
