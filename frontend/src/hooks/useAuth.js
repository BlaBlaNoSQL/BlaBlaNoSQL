import { use } from "react";
import { AuthContext } from "../contexts/AuthContext.js";

/**
 * Session of the person using the application.
 * @returns {import("../contexts/AuthContext.js").AuthContextValue}
 */
export function useAuth() {
    const value = use(AuthContext);
    if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
    return value;
}
