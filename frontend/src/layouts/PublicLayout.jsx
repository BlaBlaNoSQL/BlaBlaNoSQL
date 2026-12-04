import { useRef } from "react";
import { Outlet } from "react-router";
import { Footer } from "../components/Footer.jsx";
import { Navbar } from "../components/Navbar.jsx";
import { useFocusOnNavigation } from "../hooks/useFocusOnNavigation.js";
import styles from "./PublicLayout.module.css";

const MAIN_ID = "contenu";

/** Frame of the pages anyone can open: skip link, navigation, content, footer. */
export function PublicLayout() {
    const mainRef = useRef(null);
    useFocusOnNavigation(mainRef);

    return (
        <>
            <a href={`#${MAIN_ID}`} className={styles.skipLink}>
                Aller au contenu
            </a>
            <Navbar />
            <main ref={mainRef} id={MAIN_ID} tabIndex={-1} className={styles.main}>
                <Outlet />
            </main>
            <Footer />
        </>
    );
}
