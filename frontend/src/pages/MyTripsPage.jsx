import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ConfirmAction } from "../components/ConfirmAction.jsx";
import { DataState, EmptyState } from "../components/DataState.jsx";
import { FormAlert } from "../components/FormAlert.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { StatusBadge } from "../components/StatusBadge.jsx";
import { formatShortDay, formatTime, isPast, plural } from "../format.js";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { useMyBookings, useMyTrips } from "../hooks/useTrips.js";
import { ROUTES, tripPath } from "../routes.js";
import * as tripsService from "../services/trips.service.js";
import { describeTripError } from "./tripErrors.js";
import styles from "./MyTripsPage.module.css";

/** Tabs of the screen, kept in the address (`?onglet=…`) so that each one can be linked to. */
const TABS = [
    { key: "a-venir", label: "À venir" },
    { key: "passes", label: "Passés" },
    { key: "publies", label: "Publiés", driverOnly: true },
];

const BOOKING_STATUS = {
    confirmed: { label: "Confirmée", tone: "primary" },
    pending: { label: "En attente", tone: "warning" },
    cancelled: { label: "Annulée", tone: "neutral" },
};

/** "Mes trajets" (mock-ups 06, 06b, 06c): the bookings to come, the past ones and, for a driver, the published trips. */
export function MyTripsPage() {
    const { user } = useAuth();
    const [query] = useSearchParams();
    const tabs = TABS.filter((tab) => !tab.driverOnly || user?.role === "conducteur");
    const current = tabs.find((tab) => tab.key === query.get("onglet")) ?? tabs[0];

    return (
        <div className={`container ${styles.page}`}>
            <PageTitle title="Mes trajets" className={styles.title} />

            <nav aria-label="Catégories de trajets" className={styles.tabsNav}>
                <ul className={styles.tabs}>
                    {tabs.map((tab) => (
                        <li key={tab.key}>
                            <Link
                                to={`${ROUTES.myTrips}?onglet=${tab.key}`}
                                // The tab bar stays on screen: the focus stays on the tab chosen
                                state={{ keepFocus: true }}
                                className={styles.tab}
                                aria-current={tab.key === current.key ? "page" : undefined}
                            >
                                {tab.label}
                            </Link>
                        </li>
                    ))}
                </ul>
            </nav>

            {current.key === "publies" ? <PublishedTrips /> : <Bookings past={current.key === "passes"} />}
        </div>
    );
}

/** @param {{ past: boolean }} props */
function Bookings({ past }) {
    const { status, data, error, refresh } = useMyBookings();
    // Cancelled here: the line is updated in place rather than reloading the whole list
    const [cancelledIds, setCancelledIds] = useState(() => new Set());
    // shortcut: a booking whose trip was deleted (trip null) is not listed; show it as such if people ask for it
    const bookings = (data ?? [])
        .filter((booking) => booking.trip !== null)
        .map((booking) => (cancelledIds.has(booking.id) ? { ...booking, status: "cancelled" } : booking))
        .filter((booking) => isPast(booking.trip.departureTime) === past)
        .sort((a, b) => (past ? -1 : 1) * a.trip.departureTime.localeCompare(b.trip.departureTime));

    return (
        <DataState
            status={status}
            loadingLabel="Chargement de vos réservations…"
            errorMessage={error && describeTripError(error, "Vos réservations n'ont pas pu être chargées.")}
            onRetry={refresh}
        >
            {bookings.length === 0 ? (
                <EmptyState title={past ? "Aucun trajet passé" : "Aucune réservation à venir"}>
                    {!past && (
                        <Link to={ROUTES.search} className="button button-primary">
                            Rechercher un trajet
                        </Link>
                    )}
                </EmptyState>
            ) : (
                <ul className={styles.list}>
                    {bookings.map((booking) => (
                        <BookingRow
                            key={booking.id}
                            booking={booking}
                            canCancel={!past}
                            onCancelled={() => setCancelledIds((ids) => new Set(ids).add(booking.id))}
                        />
                    ))}
                </ul>
            )}
        </DataState>
    );
}

/**
 * @param {object} props
 * @param {import("../services/trips.service.js").Booking} props.booking
 * @param {boolean} props.canCancel
 * @param {() => void} props.onCancelled
 */
function BookingRow({ booking, canCancel, onCancelled }) {
    const { getToken } = useAuth();
    const [isJustCancelled, setIsJustCancelled] = useState(false);
    const noteRef = useRef(null);
    const cancel = useFormSubmit(async () => {
        await tripsService.cancelBooking(getToken(), booking.id);
        setIsJustCancelled(true);
        onCancelled();
    });

    // The cancel buttons disappear: the focus goes to the message that replaces them, which is then read out
    useEffect(() => {
        if (isJustCancelled) noteRef.current?.focus();
    }, [isJustCancelled]);

    const { trip } = booking;
    const route = `${trip.originCity} → ${trip.destinationCity}`;
    const bookingStatus = BOOKING_STATUS[booking.status] ?? { label: booking.status, tone: "neutral" };
    const isActive = booking.status !== "cancelled";

    return (
        <TripRow
            trip={trip}
            detail={[trip.driver.name && `Conducteur : ${trip.driver.name}`, plural(booking.seats, "place")]
                .filter(Boolean)
                .join(" · ")}
            badge={
                <StatusBadge tone={isActive && isPast(trip.departureTime) ? "neutral" : bookingStatus.tone}>
                    {isActive && isPast(trip.departureTime) ? "Terminé" : bookingStatus.label}
                </StatusBadge>
            }
        >
            {canCancel && isActive && (
                <ConfirmAction
                    label="Annuler"
                    context={`la réservation ${route}`}
                    question={`Annuler la réservation ${route} ?`}
                    confirmLabel="Oui, annuler"
                    keepLabel="Non, la garder"
                    busyLabel="Annulation…"
                    isBusy={cancel.status === "loading"}
                    onConfirm={() => cancel.submit()}
                />
            )}
            {isJustCancelled && (
                <p ref={noteRef} tabIndex={-1} className={styles.note}>
                    Réservation {route} annulée.
                </p>
            )}
            {cancel.status === "error" && (
                <div className={styles.rowError}>
                    <FormAlert message={describeTripError(cancel.error, "L'annulation a échoué. Réessayez.")} />
                </div>
            )}
        </TripRow>
    );
}

function PublishedTrips() {
    const { status, data, error, refresh } = useMyTrips();
    // Upcoming first, soonest at the top; past trips after them, latest first
    const trips = [...(data ?? [])].sort((a, b) => {
        const pastA = isPast(a.departureTime);
        if (pastA !== isPast(b.departureTime)) return pastA ? 1 : -1;
        return (pastA ? -1 : 1) * a.departureTime.localeCompare(b.departureTime);
    });

    return (
        <DataState
            status={status}
            loadingLabel="Chargement de vos trajets publiés…"
            errorMessage={error && describeTripError(error, "Vos trajets publiés n'ont pas pu être chargés.")}
            onRetry={refresh}
        >
            {trips.length === 0 ? (
                <EmptyState title="Vous n'avez publié aucun trajet">
                    <Link to={ROUTES.publish} className="button button-primary">
                        Publier un trajet
                    </Link>
                </EmptyState>
            ) : (
                <ul className={styles.list}>
                    {trips.map((trip) => (
                        <TripRow
                            key={trip.id}
                            trip={trip}
                            detail={`${plural(trip.seatsTotal - trip.seatsLeft, "place")} réservée${trip.seatsTotal - trip.seatsLeft > 1 ? "s" : ""} sur ${trip.seatsTotal}`}
                            badge={
                                <StatusBadge tone={isPast(trip.departureTime) ? "neutral" : "primary"}>
                                    {isPast(trip.departureTime) ? "Terminé" : "Publié"}
                                </StatusBadge>
                            }
                        />
                    ))}
                </ul>
            )}
        </DataState>
    );
}

/**
 * One line of the lists: date, route, detail, status, link to the trip and extra actions.
 * @param {object} props
 * @param {import("../services/trips.service.js").Trip} props.trip
 * @param {string} props.detail
 * @param {import("react").ReactNode} props.badge
 * @param {import("react").ReactNode} [props.children] Extra actions
 */
function TripRow({ trip, detail, badge, children }) {
    const route = `${trip.originCity} → ${trip.destinationCity}`;
    return (
        <li className={styles.row}>
            <p className={styles.when}>
                <span className={styles.day}>{formatShortDay(trip.departureTime)}</span>
                <time dateTime={trip.departureTime} className={styles.time}>
                    {formatTime(trip.departureTime)}
                </time>
            </p>
            <div className={styles.what}>
                <h2 className={styles.route}>{route}</h2>
                <p className={styles.detail}>{detail}</p>
            </div>
            <div className={styles.actions}>
                {badge}
                <Link to={tripPath(trip.id)} className="button button-secondary">
                    Détails<span className="visually-hidden"> du trajet {route}</span>
                </Link>
                {children}
            </div>
        </li>
    );
}
