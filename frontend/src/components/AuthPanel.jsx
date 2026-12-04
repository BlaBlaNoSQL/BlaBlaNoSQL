import { Link, NavLink } from "react-router";
import logo from "../assets/logo.svg";
import route from "../assets/illustrations/auth-route.svg";
import { APP_NAME } from "../config.js";
import { ROUTES } from "../routes.js";
import { PageTitle } from "./PageTitle.jsx";
import styles from "./AuthPanel.module.css";

/**
 * Frame of the login and sign-up screens: a brand panel, then the form under the tabs
 * "Connexion" / "Inscription" (two screens, so two links).
 * @param {object} props
 * @param {string} props.title Name of the screen, shown in the browser tab
 * @param {string} props.heading Main heading above the form
 * @param {string} props.brandTitle Headline of the brand panel
 * @param {string} props.brandLead Sentence under the headline
 * @param {import("react").ReactNode} props.children The form
 */
export function AuthPanel({ title, heading, brandTitle, brandLead, children }) {
    return (
        <div className={styles.screen}>
            <div className={styles.brand}>
                <Link to={ROUTES.home} className={styles.logo} aria-label={`${APP_NAME} : accueil`}>
                    <img src={logo} alt="" width="28" height="28" />
                    {APP_NAME}
                </Link>
                <div className={styles.brandText}>
                    <p className={styles.brandTitle}>{brandTitle}</p>
                    <p className={styles.brandLead}>{brandLead}</p>
                </div>
                <img src={route} alt="" width="480" height="160" className={styles.route} />
            </div>

            <div className={styles.formSide}>
                <div className={styles.formBox}>
                    <nav aria-label="Connexion ou inscription" className={styles.tabs}>
                        <NavLink to={ROUTES.login} className={styles.tab}>
                            Connexion
                        </NavLink>
                        <NavLink to={ROUTES.register} className={styles.tab}>
                            Inscription
                        </NavLink>
                    </nav>
                    <PageTitle title={title} className={styles.heading}>
                        {heading}
                    </PageTitle>
                    {children}
                    <p className={styles.note}>Session sécurisée par jeton JWT.</p>
                </div>
            </div>
        </div>
    );
}
