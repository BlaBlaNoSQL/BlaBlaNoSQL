import { useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { useAuth } from "../hooks/useAuth.js";
import { ROUTES } from "../routes.js";

/**
 * Guard of the screens reserved for people who are logged in. Without a session, it sends to the login screen
 * and remembers the requested page so that the login screen can bring the person back to it.
 * It only decides what is displayed: the API checks the rights for real.
 */
export function RequireAuth() {
    const { user, hasExpired } = useAuth();
    const location = useLocation();
    const [wasLoggedIn, setWasLoggedIn] = useState(false);

    if (user && !wasLoggedIn) setWasLoggedIn(true);

    if (!user) {
        // A person who has just logged out is not sent back here by the next login: only a person who never was
        // logged in, or whose session has expired, remembers the requested page
        const remember = !wasLoggedIn || hasExpired;
        return <Navigate to={ROUTES.login} replace state={remember ? { from: location } : undefined} />;
    }
    return <Outlet />;
}
