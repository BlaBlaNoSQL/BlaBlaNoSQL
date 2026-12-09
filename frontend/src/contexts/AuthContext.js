import { createContext } from "react";

/**
 * @typedef {object} AuthContextValue
 * @property {import("../services/auth.service.js").User | null} user The person logged in, null without a session
 * @property {(credentials: { email: string, password: string }) => Promise<void>} login
 * @property {(account: { firstName: string, lastName: string, email: string, password: string, role: "passager" | "conducteur" }) => Promise<void>} register
 *   Creates the account, then logs the person in;
 *   throws an ApiError "REGISTERED_LOGIN_FAILED" when the account exists but the login failed
 * @property {() => Promise<void>} logout Always ends the session on this device, even if the API cannot be reached
 * @property {boolean} hasExpired True when the last session was closed because the API refused its token
 * @property {() => void} expireSession Closes a session whose token the API refused (401)
 * @property {() => string | null} getToken Access token of the session, to hand to src/services/ (never stored)
 */

/** @type {import("react").Context<AuthContextValue | null>} */
export const AuthContext = createContext(null);
