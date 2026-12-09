import { PageTitle } from "../components/PageTitle.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { ProfileRating } from "./ProfileRating.jsx";
import styles from "./ProfilePage.module.css";

/** What each role is called, and what it allows. The rights come from docs/securite/jwt.md. */
const ROLES = {
    passager: {
        label: "Passager",
        description:
            "Avec un compte passager, vous pouvez rechercher des trajets, réserver des places et annuler vos réservations.",
    },
    conducteur: {
        label: "Conducteur",
        description:
            "Avec un compte conducteur, vous pouvez publier, modifier et supprimer vos trajets, en plus de tout ce que fait un passager.",
    },
    admin: {
        label: "Administrateur",
        description: "Avec un compte administrateur, vous pouvez modérer les trajets, les avis et les comptes.",
    },
};

/** @param {string} word @returns {string} First letter, in capital */
const firstLetter = (word) => Array.from(word)[0]?.toUpperCase() ?? "";

/** Profile screen (mock-up 08): who is logged in, their average rating, and the button that ends the session. */
export function ProfilePage() {
    const { user, logout } = useAuth();
    // Ending the session sends back to the login screen: RequireAuth does it, as soon as the session is gone
    const { status, submit } = useFormSubmit(logout);

    // Only reachable behind RequireAuth; the guard sends away as soon as the session is gone
    if (!user) return null;

    const fullName = `${user.firstName} ${user.lastName}`;
    const role = ROLES[user.role] ?? { label: user.role, description: "" };

    return (
        <div className={`container ${styles.page}`}>
            <PageTitle title="Mon profil" className={styles.title} />

            <div className={styles.layout}>
                <div className={styles.main}>
                    <section className={styles.card} aria-labelledby="profile-name">
                        <div className={styles.identity}>
                            <span className={styles.avatar} aria-hidden="true">
                                {firstLetter(user.firstName)}
                                {firstLetter(user.lastName)}
                            </span>
                            <div className={styles.identityText}>
                                <h2 id="profile-name" className={styles.name}>
                                    {fullName}
                                </h2>
                                <p className={styles.email}>{user.email}</p>
                            </div>
                            <span className={styles.badge}>Rôle : {role.label.toLowerCase()}</span>
                        </div>
                        <p className={styles.description}>{role.description}</p>
                    </section>

                    <ProfileRating userId={user.id} />

                    <section className={styles.card} aria-labelledby="account-info">
                        <h2 id="account-info" className={styles.cardTitle}>
                            Informations du compte
                        </h2>
                        <table className={styles.table}>
                            <tbody>
                                <tr>
                                    <th scope="row">Prénom</th>
                                    <td>{user.firstName}</td>
                                </tr>
                                <tr>
                                    <th scope="row">Nom</th>
                                    <td>{user.lastName}</td>
                                </tr>
                                <tr>
                                    <th scope="row">Adresse e-mail</th>
                                    <td>{user.email}</td>
                                </tr>
                                <tr>
                                    <th scope="row">Rôle</th>
                                    <td>{role.label}</td>
                                </tr>
                            </tbody>
                        </table>
                    </section>
                </div>

                <section className={`${styles.card} ${styles.session}`} aria-labelledby="session-title">
                    <p className={styles.eyebrow}>Session</p>
                    <h2 id="session-title" className={styles.sessionTitle}>
                        Session ouverte sur cet appareil
                    </h2>
                    <p className={styles.sessionText}>
                        Se déconnecter ferme la session. Il faudra saisir à nouveau votre adresse e-mail et votre mot de
                        passe pour revenir.
                    </p>
                    <button
                        type="button"
                        disabled={status === "loading"}
                        className="button button-primary"
                        onClick={() => submit()}
                    >
                        {status === "loading" ? "Déconnexion en cours…" : "Se déconnecter"}
                    </button>
                </section>
            </div>
        </div>
    );
}
