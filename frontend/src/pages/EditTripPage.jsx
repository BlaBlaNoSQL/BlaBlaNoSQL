import { Link, useNavigate, useParams } from "react-router";
import { DataState } from "../components/DataState.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { useTrip } from "../hooks/useTrips.js";
import { PUBLISHED_TRIPS_PATH, tripPath } from "../routes.js";
import * as tripsService from "../services/trips.service.js";
import { canBeChanged } from "../tripStatus.js";
import { TripForm } from "./TripForm.jsx";
import { describeTripError } from "./tripErrors.js";
import styles from "./TripForm.module.css";

/** Screen to edit a published trip ("Modifier" of mock-up 06c). For its driver only; the API checks it for real. */
export function EditTripPage() {
    const { tripId } = useParams();
    const { status, data, error, refresh } = useTrip(tripId);

    return (
        <div className={`container ${styles.page}`}>
            <PageTitle title="Modifier le trajet" className={styles.title} />
            <div className={styles.content}>
                <DataState
                    status={status}
                    loadingLabel="Chargement du trajet…"
                    errorMessage={error && describeTripError(error, "Le trajet n'a pas pu être chargé. Réessayez.")}
                    onRetry={refresh}
                    placeholders={2}
                >
                    {data && <EditTrip key={data.id} trip={data} />}
                </DataState>
            </div>
        </div>
    );
}

/** @param {{ trip: import("../services/trips.service.js").Trip }} props */
function EditTrip({ trip }) {
    const { user, getToken } = useAuth();
    const navigate = useNavigate();
    const { status, error, submit } = useFormSubmit(async (values) => {
        const changes = Object.fromEntries(Object.entries(values).filter(([field, value]) => value !== trip[field]));
        const hasChanges = Object.keys(changes).length > 0;
        // The API refuses an empty body
        if (hasChanges) await tripsService.updateTrip(getToken(), trip.id, changes);

        const route = `${trip.originCity} → ${trip.destinationCity}`;
        const text = hasChanges ? `Trajet ${route} modifié.` : `Aucune modification : trajet ${route} inchangé.`;
        // The list gives the focus to the message, which is then read out
        navigate(PUBLISHED_TRIPS_PATH, { replace: true, state: { keepFocus: true, notice: { text } } });
    });

    const blocker =
        trip.driver.id !== user?.id
            ? "Seul le conducteur de ce trajet peut le modifier."
            : !canBeChanged(trip)
              ? "Ce trajet est déjà parti ou annulé : il ne peut plus être modifié."
              : null;
    if (blocker) {
        return (
            <>
                <p className={styles.lead}>{blocker}</p>
                <p>
                    <Link to={tripPath(trip.id)} className="button button-primary">
                        Voir le trajet
                    </Link>
                </p>
            </>
        );
    }

    return (
        <TripForm
            trip={trip}
            submitLabel="Enregistrer"
            busyLabel="Enregistrement…"
            isBusy={status === "loading"}
            errorMessage={status === "error" ? describeUpdateError(error) : null}
            cancelTo={PUBLISHED_TRIPS_PATH}
            onSubmit={submit}
        />
    );
}

/** @param {{ code?: string, status?: number | null }} error @returns {string} */
function describeUpdateError(error) {
    // The form never offers fewer seats than booked when it opens: someone booked since then
    if (error.status === 409) {
        return "Des places ont été réservées entre-temps. Proposez plus de places, ou rechargez le trajet.";
    }
    return describeTripError(error, "Le trajet n'a pas pu être modifié. Réessayez.");
}
