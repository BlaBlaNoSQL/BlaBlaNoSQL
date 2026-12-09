import { useRef } from "react";
import { Outlet } from "react-router";
import { useFocusOnNavigation } from "../hooks/useFocusOnNavigation.js";
import styles from "./AuthLayout.module.css";

/** Frame of the login and sign-up screens: they fill the page, without the navigation and the footer. */
export function AuthLayout() {
    const mainRef = useRef(null);
    useFocusOnNavigation(mainRef);

    return (
        <main ref={mainRef} tabIndex={-1} className={styles.main}>
            <Outlet />
        </main>
    );
}
