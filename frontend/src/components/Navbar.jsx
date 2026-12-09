import { useRef, useState } from "react";
import { Link, NavLink } from "react-router";
import logo from "../assets/logo.svg";
import { APP_NAME } from "../config.js";
import { useAuth } from "../hooks/useAuth.js";
import { ROUTES } from "../routes.js";
import styles from "./Navbar.module.css";

/** Entries shown to everyone. `end` keeps a link from matching the pages below its path. */
const NAV_LINKS = [
    { to: ROUTES.home, label: "Accueil", end: true },
    { to: ROUTES.search, label: "Rechercher" },
];

/** Main navigation. Below the breakpoint, the links fold into a menu opened by a button. */
export function Navbar() {
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const menuButtonRef = useRef(null);
    const { user } = useAuth();
    // Logged out, the way in; logged in, one's trips and profile; for a driver, publishing too
    const links = [
        ...NAV_LINKS,
        ...(user ? [{ to: ROUTES.myTrips, label: "Mes trajets" }] : []),
        ...(user?.role === "conducteur" ? [{ to: ROUTES.publish, label: "Publier un trajet" }] : []),
        user ? { to: ROUTES.profile, label: "Mon profil" } : { to: ROUTES.login, label: "Connexion" },
    ];

    const closeMenu = () => setIsMenuOpen(false);

    const handleKeyDown = (event) => {
        if (event.key === "Escape" && isMenuOpen) {
            closeMenu();
            menuButtonRef.current?.focus();
        }
    };

    return (
        // The header is not interactive itself: it only catches Escape coming from the menu it contains
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions
        <header className={styles.header} onKeyDown={handleKeyDown}>
            <div className={`container ${styles.inner}`}>
                <Link to={ROUTES.home} className={styles.logo} aria-label={`${APP_NAME} : accueil`} onClick={closeMenu}>
                    <img src={logo} alt="" width="28" height="28" />
                    {APP_NAME}
                </Link>

                <button
                    ref={menuButtonRef}
                    type="button"
                    className={`button button-secondary ${styles.menuButton}`}
                    aria-expanded={isMenuOpen}
                    aria-controls="main-navigation"
                    onClick={() => setIsMenuOpen((isOpen) => !isOpen)}
                >
                    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
                        <path
                            d={isMenuOpen ? "M4 4l10 10M14 4L4 14" : "M2.5 4.5h13M2.5 9h13M2.5 13.5h13"}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                        />
                    </svg>
                    Menu
                </button>

                <nav
                    id="main-navigation"
                    className={isMenuOpen ? `${styles.nav} ${styles.navOpen}` : styles.nav}
                    aria-label="Navigation principale"
                >
                    <ul className={styles.links}>
                        {links.map(({ to, label, end }) => (
                            <li key={to}>
                                <NavLink to={to} end={end} className={styles.link} onClick={closeMenu}>
                                    {label}
                                </NavLink>
                            </li>
                        ))}
                    </ul>
                </nav>
            </div>
        </header>
    );
}
