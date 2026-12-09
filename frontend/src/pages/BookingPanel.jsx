import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { ConfirmAction } from "../components/ConfirmAction.jsx";
import { FormAlert } from "../components/FormAlert.jsx";
import { StatusBadge } from "../components/StatusBadge.jsx";
import { formatPrice, formatSeatsLeft, isPast, plural } from "../format.js";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { ROUTES, trackingPath } from "../routes.js";
import * as tripsService from "../services/trips.service.js";
import { describeTripError } from "./tripErrors.js";
import styles from "./BookingPanel.module.css";

/**
 * Price and booking of a trip (mock-ups 03 and 03b): choice of the number of seats, booking, then confirmation
 * with the way to cancel. The API checks the rights and the seats left for real.
 * @param {object} props
 * @param {import("../services/trips.service.js").Trip} props.trip
 * @param {(trip: import("../services/trips.service.js").Trip) => void} props.onTripChange Seats left changed
 */
export function BookingPanel({ trip, onTripChange }) {
    const { user, getToken } = useAuth();
    const location = useLocation();
    const [seats, setSeats] = useState(1);
    const [booking, setBooking] = useState(null);
    const [isCancelled, setIsCancelled] = useState(false);
    const confirmationRef = useRef(null);
    const cancelledRef = useRef(null);

    // The button pressed disappears: the focus goes to the message that replaces it, which is then read out
    useEffect(() => {
        if (booking) confirmationRef.current?.focus();
    }, [booking]);
    useEffect(() => {
        if (isCancelled) cancelledRef.current?.focus();
    }, [isCancelled]);

    const book = useFormSubmit(async () => {
        const created = await tripsService.bookTrip(getToken(), trip.id, seats);
        setBooking(created);
        setIsCancelled(false);
        // The answer does not carry the trip: the seats left are updated here, the API checked them
        onTripChange({ ...trip, seatsLeft: trip.seatsLeft - created.seats });
    });

    const cancel = useFormSubmit(async () => {
        await tripsService.cancelBooking(getToken(), booking.id);
        onTripChange({ ...trip, seatsLeft: trip.seatsLeft + booking.seats });
        setBooking(null);
        setIsCancelled(true);
        setSeats(1);
    });

    const isOwnTrip = user?.id === trip.driver.id;
    const hasLeft = isPast(trip.departureTime);
    const maxSeats = Math.max(1, trip.seatsLeft);
    const chosenSeats = Math.min(seats, maxSeats);

    return (
        <aside className={styles.panel} aria-labelledby="booking-title">
            <h2 id="booking-title" className="visually-hidden">
                Réservation
            </h2>
            <div className={styles.priceRow}>
                <p className={styles.price}>{formatPrice(trip.price)}</p>
                <p className={styles.unit}>par place</p>
            </div>
            <StatusBadge tone={trip.seatsLeft === 0 ? "neutral" : "primary"}>
                {formatSeatsLeft(trip.seatsLeft)}
            </StatusBadge>

            {booking ? (
                <div ref={confirmationRef} tabIndex={-1} className={styles.confirmation}>
                    <p className={styles.confirmationTitle}>Réservation confirmée</p>
                    <p>
                        {plural(booking.seats, "place")} pour {formatPrice(booking.seats * trip.price)}. Retrouvez-la
                        dans « Mes trajets ».
                    </p>
                    <div className={styles.confirmationActions}>
                        <Link to={ROUTES.myTrips} className={styles.textLink}>
                            Voir mes trajets
                        </Link>
                        {/* Mock-up 03b: the position will show there once the driver has left */}
                        <Link to={trackingPath(trip.id)} className={styles.textLink}>
                            Suivre le trajet
                        </Link>
                    </div>
                    <ConfirmAction
                        label="Annuler la réservation"
                        question="Annuler cette réservation ? Les places seront remises en vente."
                        confirmLabel="Oui, annuler"
                        keepLabel="Non, la garder"
                        busyLabel="Annulation…"
                        isBusy={cancel.status === "loading"}
                        onConfirm={() => cancel.submit()}
                    />
                    <FormAlert
                        message={
                            cancel.status === "error"
                                ? describeTripError(cancel.error, "L'annulation a échoué. Réessayez.")
                                : null
                        }
                    />
                </div>
            ) : (
                <BookingForm
                    trip={trip}
                    seats={chosenSeats}
                    maxSeats={maxSeats}
                    onSeatsChange={setSeats}
                    blocker={
                        hasLeft
                            ? "Ce trajet est déjà parti."
                            : isOwnTrip
                              ? "C'est votre trajet : vos passagers sont listés sur cette page."
                              : trip.seatsLeft === 0
                                ? "Ce trajet est complet."
                                : null
                    }
                    isLoggedIn={Boolean(user)}
                    loginState={{ from: location }}
                    submit={book}
                />
            )}

            {isCancelled && (
                <p ref={cancelledRef} tabIndex={-1} className={styles.note}>
                    Votre réservation est annulée.
                </p>
            )}
        </aside>
    );
}

/**
 * @param {object} props
 * @param {import("../services/trips.service.js").Trip} props.trip
 * @param {number} props.seats
 * @param {number} props.maxSeats
 * @param {(seats: number) => void} props.onSeatsChange
 * @param {string | null} props.blocker Why the trip cannot be booked, if it cannot
 * @param {boolean} props.isLoggedIn
 * @param {object} props.loginState Lets the login screen bring the person back here
 * @param {ReturnType<typeof useFormSubmit>} props.submit
 */
function BookingForm({ trip, seats, maxSeats, onSeatsChange, blocker, isLoggedIn, loginState, submit }) {
    if (blocker) return <p className={styles.note}>{blocker}</p>;

    return (
        <>
            <div className={styles.row}>
                <span id="seats-label">Nombre de places</span>
                <div className={styles.stepper} role="group" aria-labelledby="seats-label">
                    <button
                        type="button"
                        className={styles.step}
                        aria-label="Une place de moins"
                        disabled={seats <= 1}
                        onClick={() => onSeatsChange(seats - 1)}
                    >
                        −
                    </button>
                    <output className={styles.count} aria-live="polite">
                        {seats}
                    </output>
                    <button
                        type="button"
                        className={styles.step}
                        aria-label="Une place de plus"
                        disabled={seats >= maxSeats}
                        onClick={() => onSeatsChange(seats + 1)}
                    >
                        +
                    </button>
                </div>
            </div>
            <div className={`${styles.row} ${styles.total}`}>
                <span>Total</span>
                <span>{formatPrice(seats * trip.price)}</span>
            </div>

            {isLoggedIn ? (
                <button
                    type="button"
                    className="button button-primary"
                    // aria-disabled: a disabled button would drop the focus; a second press is ignored anyway
                    aria-disabled={submit.status === "loading"}
                    onClick={() => submit.submit()}
                >
                    {submit.status === "loading" ? "Réservation en cours…" : `Réserver ${plural(seats, "place")}`}
                </button>
            ) : (
                <Link to={ROUTES.login} state={loginState} className="button button-primary">
                    Se connecter pour réserver
                </Link>
            )}
            <FormAlert
                message={
                    submit.status === "error"
                        ? describeTripError(submit.error, "La réservation a échoué. Réessayez.")
                        : null
                }
            />
        </>
    );
}
