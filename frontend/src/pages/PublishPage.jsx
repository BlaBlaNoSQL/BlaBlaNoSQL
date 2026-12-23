import { Link, useNavigate } from "react-router";
import { PageTitle } from "../components/PageTitle.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { ROUTES, tripPath } from "../routes.js";
import * as tripsService from "../services/trips.service.js";
import { TripForm } from "./TripForm.jsx";
import { describeTripError } from "./tripErrors.js";
import styles from "./TripForm.module.css";

/** Screen to publish a trip (mock-up 05). Shown to drivers only; the API checks the role for real. */
export function PublishPage() {
    const { user, getToken } = useAuth();
    const navigate = useNavigate();
    const { status, error, submit } = useFormSubmit(async (trip) => {
        const published = await tripsService.publishTrip(getToken(), trip);
        navigate(tripPath(published.id), { replace: true });
    });

    if (user?.role !== "conducteur") {
        return (
            <div className={`container ${styles.page}`}>
                <PageTitle title="Publier un trajet" className={styles.title} />
                <p className={styles.lead}>
                    Seuls les comptes conducteur peuvent publier un trajet. Votre compte est un compte passager : vous
                    pouvez rechercher et réserver des trajets.
                </p>
                <Link to={ROUTES.search} className="button button-primary">
                    Rechercher un trajet
                </Link>
            </div>
        );
    }

    return (
        <div className={`container ${styles.page}`}>
            <div>
                <PageTitle title="Publier un trajet" className={styles.title} />
                <p className={styles.lead}>Votre trajet sera visible dans les recherches dès sa publication.</p>
            </div>

            <TripForm
                submitLabel="Publier le trajet"
                busyLabel="Publication en cours…"
                isBusy={status === "loading"}
                errorMessage={
                    status === "error" ? describeTripError(error, "Le trajet n'a pas pu être publié. Réessayez.") : null
                }
                cancelTo={ROUTES.myTrips}
                onSubmit={submit}
            />
        </div>
    );
}
