import carIcon from "../assets/icons/car.svg";
import checkIcon from "../assets/icons/check.svg";
import plusIcon from "../assets/icons/plus.svg";
import { ApiStatus } from "../components/ApiStatus.jsx";
import { HeroIllustration } from "../components/HeroIllustration.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { SearchForm } from "../components/SearchForm.jsx";
import styles from "./HomePage.module.css";

const STEPS = [
    {
        icon: plusIcon,
        title: "Publiez votre trajet",
        text: "Indiquez départ, arrivée, horaire, nombre de places et prix par passager.",
    },
    {
        icon: checkIcon,
        title: "Réservez une place",
        text: "Filtrez par lieu, date et note du conducteur, puis réservez ou annulez en un clic.",
    },
    {
        icon: carIcon,
        title: "Suivez en temps réel",
        text: "Position du véhicule, progression du trajet et historique du parcours.",
    },
];

export function HomePage() {
    return (
        <div className="container">
            <div className={styles.hero}>
                <div className={styles.heroRow}>
                    <div className={styles.intro}>
                        <p className={styles.tagline}>Covoiturage en temps réel</p>
                        <PageTitle title="Accueil" className={styles.title}>
                            <span className={styles.titleLine}>Partagez la route,</span>{" "}
                            <span className={styles.titleLine}>suivez-la en direct.</span>
                        </PageTitle>
                        <p className={styles.lead}>
                            Publiez un trajet, réservez une place en quelques clics et suivez la position du véhicule
                            jusqu'à l'arrivée.
                        </p>
                    </div>
                    <HeroIllustration />
                </div>
                <section aria-labelledby="search-title">
                    <h2 id="search-title" className="visually-hidden">
                        Rechercher un trajet
                    </h2>
                    <SearchForm headingId="search-title" />
                </section>
                <ApiStatus />
            </div>

            <section className={styles.steps} aria-labelledby="steps-title">
                <h2 id="steps-title" className={styles.stepsTitle}>
                    Comment ça marche
                </h2>
                <ul className={styles.stepList}>
                    {STEPS.map(({ icon, title, text }) => (
                        <li key={title} className={styles.step}>
                            <span className={styles.stepIcon}>
                                <img src={icon} alt="" width="24" height="24" />
                            </span>
                            <h3 className={styles.stepTitle}>{title}</h3>
                            <p className={styles.stepText}>{text}</p>
                        </li>
                    ))}
                </ul>
            </section>
        </div>
    );
}
