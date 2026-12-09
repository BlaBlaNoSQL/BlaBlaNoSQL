import { useCallback, useMemo, useRef, useState } from "react";
import { ApiError } from "../services/apiClient.js";
import * as authService from "../services/auth.service.js";
import { AuthContext } from "./AuthContext.js";

/**
 * Holds the session. The access token stays in memory only (never in localStorage, docs/securite/jwt.md):
 * reloading the page ends the session until the API team settles how it is renewed (`POST /auth/refresh`).
 * @param {{ children: import("react").ReactNode }} props
 */
export function AuthProvider({ children }) {
    const [user, setUser] = useState(null);
    const [hasExpired, setHasExpired] = useState(false);
    const tokenRef = useRef(null);

    const login = useCallback(async (credentials) => {
        const token = await authService.login(credentials);
        const loggedUser = await authService.getMe(token);
        tokenRef.current = token;
        setUser(loggedUser);
        setHasExpired(false);
    }, []);

    const register = useCallback(
        async (account) => {
            await authService.register(account);
            try {
                await login({ email: account.email, password: account.password });
            } catch {
                // The account exists: sending the form again would only end in a conflict
                throw new ApiError("REGISTERED_LOGIN_FAILED", "The account was created but the login failed");
            }
        },
        [login],
    );

    const logout = useCallback(async () => {
        const token = tokenRef.current;
        try {
            if (token) await authService.logout(token);
        } catch (error) {
            // The person asked to leave: the session is closed here even if the API did not confirm
            console.warn("Logout was not confirmed by the API", error);
        } finally {
            tokenRef.current = null;
            setUser(null);
        }
    }, []);

    // The API refused the token: nothing to tell it, the session is closed here and the login screen says why
    const expireSession = useCallback(() => {
        tokenRef.current = null;
        setUser(null);
        setHasExpired(true);
    }, []);

    const getToken = useCallback(() => tokenRef.current, []);

    const value = useMemo(
        () => ({ user, hasExpired, login, register, logout, expireSession, getToken }),
        [user, hasExpired, login, register, logout, expireSession, getToken],
    );

    return <AuthContext value={value}>{children}</AuthContext>;
}
