import { useEffect, useEffectEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { ROUTES } from "../routes.js";
import { useAuth } from "./useAuth.js";

/**
 * When the API answers 401 to a person who is logged in, their session is over: it is closed here too, and the
 * person is sent to the login screen, which says why and brings them back to this page afterwards.
 * Called by the hooks that call the API (useApiData, useFormSubmit), so that every screen behaves the same way.
 * @param {unknown} error Last error of the call, or null
 */
export function useLogoutOnExpiredSession(error) {
    const { user, expireSession } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const hasExpired = Boolean(user) && /** @type {{ status?: number }} */ (error)?.status === 401;

    const closeSession = useEffectEvent(() => {
        expireSession();
        navigate(ROUTES.login, { replace: true, state: { from: location } });
    });

    useEffect(() => {
        if (hasExpired) closeSession();
    }, [hasExpired]);
}
