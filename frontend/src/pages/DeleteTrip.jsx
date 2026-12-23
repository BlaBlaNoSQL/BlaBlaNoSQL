import { ConfirmAction } from "../components/ConfirmAction.jsx";
import { FormAlert } from "../components/FormAlert.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import * as tripsService from "../services/trips.service.js";
import { describeTripError } from "./tripErrors.js";
import styles from "./DeleteTrip.module.css";

/**
 * "Supprimer" action of a published trip, for its driver: asks first, says how many seats are booked, then deletes it.
 * @param {object} props
 * @param {import("../services/trips.service.js").Trip} props.trip
 * @param {(notice: { text: string }) => void} props.onDeleted Called with the message to give the focus to
 */
export function DeleteTrip({ trip, onDeleted }) {
    const { getToken } = useAuth();
    const route = `${trip.originCity} → ${trip.destinationCity}`;
    const { status, error, submit } = useFormSubmit(async () => {
        await tripsService.deleteTrip(getToken(), trip.id);
        onDeleted({ text: `Trajet ${route} supprimé.` });
    });

    const booked = trip.seatsTotal - trip.seatsLeft;
    const bookedWarning =
        booked === 0 ? "" : booked === 1 ? " 1 place est déjà réservée." : ` ${booked} places sont déjà réservées.`;

    return (
        <>
            <ConfirmAction
                label="Supprimer"
                context={`le trajet ${route}`}
                question={`Supprimer le trajet ${route} ? C'est définitif.${bookedWarning}`}
                confirmLabel="Oui, supprimer"
                keepLabel="Non, le garder"
                busyLabel="Suppression…"
                isBusy={status === "loading"}
                onConfirm={() => submit()}
            />
            {status === "error" && (
                <div className={styles.error}>
                    <FormAlert message={describeTripError(error, "La suppression a échoué. Réessayez.")} />
                </div>
            )}
        </>
    );
}
