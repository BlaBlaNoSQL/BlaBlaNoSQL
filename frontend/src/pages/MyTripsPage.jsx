import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { Avatar } from "../components/Avatar.jsx";
import { ConfirmAction } from "../components/ConfirmAction.jsx";
import { DataState, EmptyState } from "../components/DataState.jsx";
import { FormAlert } from "../components/FormAlert.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { ReviewForm } from "../components/ReviewForm.jsx";
import { StatusBadge } from "../components/StatusBadge.jsx";
import { formatLongDay, formatShortDay, formatTime, plural } from "../format.js";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { useReviewsWrittenByMe } from "../hooks/useReviews.js";
import { useMyBookings, useMyTrips } from "../hooks/useTrips.js";
import { ROUTES, editTripPath, trackingPath, tripPath } from "../routes.js";
import { reviewKey } from "../services/reviews.service.js";
import * as tripsService from "../services/trips.service.js";
import { canBeChanged, hasTakenPlace, isOver, isUnderway } from "../tripStatus.js";
import { DeleteTrip } from "./DeleteTrip.jsx";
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

/** What the review of a past booking says, in its badge. The words carry the meaning: the colour only repeats it. */
const REVIEW_BADGES = {
    pending: { label: "À évaluer", tone: "warning" },
    done: { label: "Évalué", tone: "neutral" },
    unknown: { label: "Terminé", tone: "neutral" },
};

/**
 * "Mes trajets" (mock-ups 06, 06b, 06c): the bookings to come, the past ones and, for a driver, the published trips;
 * beside them, the panel "Évaluation en attente" to rate the driver of a past trip.
 */
export function MyTripsPage() {
    const { user } = useAuth();
    const [query] = useSearchParams();
    const tabs = TABS.filter((tab) => !tab.driverOnly || user?.role === "conducteur");
    const current = tabs.find((tab) => tab.key === query.get("onglet")) ?? tabs[0];
    // Read here, not in the tab: the review panel needs the past bookings whatever the tab
    const myBookings = useMyBookings();
    const reviews = usePendingReviews(myBookings.data);
    const panelRef = useRef(null);
    const [panelFocus, setPanelFocus] = useState(0);

    // "Évaluer" pressed: the focus goes to the panel, which may be far from the button on a phone
    useEffect(() => {
        if (panelFocus > 0) panelRef.current?.focus();
    }, [panelFocus]);

    const startReview = (booking) => {
        reviews.select(reviews.keyOf(booking));
        setPanelFocus((count) => count + 1);
    };

    return (
        <div className={`container ${styles.page}`}>
            <PageTitle title="Mes trajets" className={styles.title} />

            <div className={reviews.selected ? `${styles.layout} ${styles.withPanel}` : styles.layout}>
                <div className={styles.main}>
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

                    {current.key === "publies" ? (
                        <PublishedTrips />
                    ) : (
                        <Bookings
                            past={current.key === "passes"}
                            request={myBookings}
                            reviewStateOf={reviews.stateOf}
                            onReview={startReview}
                        />
                    )}
                </div>

                {reviews.selected && (
                    <aside ref={panelRef} tabIndex={-1} className={styles.panel} aria-labelledby="review-panel-title">
                        <p id="review-panel-title" className={styles.eyebrow}>
                            Évaluation en attente
                        </p>
                        <DriverReview
                            key={reviews.keyOf(reviews.selected)}
                            booking={reviews.selected}
                            onSent={() => reviews.markSent(reviews.selected)}
                            onClose={reviews.close}
                        />
                    </aside>
                )}
            </div>
        </div>
    );
}

/**
 * Bookings of trips that are over, and whether their driver has been rated by the person logged in.
 * @param {import("../services/trips.service.js").Booking[] | null} bookings
 */
function usePendingReviews(bookings) {
    const finished = (bookings ?? []).filter(
        (booking) =>
            booking.status === "confirmed" && booking.trip && hasTakenPlace(booking.trip) && booking.trip.driver.id,
    );
    const written = useReviewsWrittenByMe(finished.map((booking) => booking.trip.driver.id));
    // Sent from this screen: known at once, without reading the reviews again
    const [sentKeys, setSentKeys] = useState(() => new Set());
    const [selectedKey, setSelectedKey] = useState(null);

    /** @param {import("../services/trips.service.js").Booking} booking */
    const keyOf = (booking) => reviewKey(booking.tripId, booking.trip.driver.id);
    const finishedIds = new Set(finished.map((booking) => booking.id));
    // Known when the reviews of its driver could be read: one person unread leaves the others known
    const isKnown = (booking) => written.status === "success" && !written.data.unread.has(booking.trip.driver.id);
    const isReviewed = (booking) => sentKeys.has(keyOf(booking)) || Boolean(written.data?.reviewed.has(keyOf(booking)));
    const pending = finished.filter((booking) => isKnown(booking) && !isReviewed(booking));

    return {
        keyOf,
        // The one chosen with "Évaluer" (kept after sending, for the thanks), else the first one still to rate
        selected: finished.find((booking) => keyOf(booking) === selectedKey) ?? pending[0] ?? null,
        /** @returns {"pending" | "done" | "unknown" | null} Null for a booking that cannot be rated */
        stateOf: (booking) => {
            if (!finishedIds.has(booking.id)) return null;
            if (isReviewed(booking)) return "done";
            return isKnown(booking) ? "pending" : "unknown";
        },
        select: setSelectedKey,
        markSent: (booking) => {
            setSentKeys((keys) => new Set(keys).add(keyOf(booking)));
            setSelectedKey(keyOf(booking));
        },
        close: () => setSelectedKey(null),
    };
}

/**
 * Rating of the driver of a past trip, in the panel.
 * @param {object} props
 * @param {import("../services/trips.service.js").Booking} props.booking
 * @param {() => void} props.onSent
 * @param {() => void} props.onClose
 */
function DriverReview({ booking, onSent, onClose }) {
    const { trip } = booking;
    // `GET /users/me/bookings` does not give the driver's name yet (see trips.service.js)
    const name = trip.driver.name;
    return (
        <ReviewForm
            tripId={trip.id}
            targetUserId={trip.driver.id}
            question={name ? `Comment s'est passé votre trajet avec ${name} ?` : "Comment s'est passé votre trajet ?"}
            targetLabel={name ?? "votre conducteur"}
            onSent={onSent}
            onClose={onClose}
            avatar={<Avatar name={name} />}
        >
            <p className={styles.panelTrip}>
                {trip.originCity} → {trip.destinationCity} · {formatLongDay(trip.departureTime).toLowerCase()}
            </p>
        </ReviewForm>
    );
}

/**
 * @param {object} props
 * @param {boolean} props.past
 * @param {ReturnType<typeof useMyBookings>} props.request
 * @param {(booking: import("../services/trips.service.js").Booking) => "pending" | "done" | "unknown" | null} props.reviewStateOf
 * @param {(booking: import("../services/trips.service.js").Booking) => void} props.onReview
 */
function Bookings({ past, request, reviewStateOf, onReview }) {
    const { status, data, error, refresh } = request;
    // Cancelled here: the line is updated in place rather than reloading the whole list
    const [cancelledIds, setCancelledIds] = useState(() => new Set());
    // shortcut: a booking whose trip was deleted (trip null) is not listed; show it as such if people ask for it
    const bookings = (data ?? [])
        .filter((booking) => booking.trip !== null)
        .map((booking) => (cancelledIds.has(booking.id) ? { ...booking, status: "cancelled" } : booking))
        .filter((booking) => isOver(booking.trip) === past)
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
                    {bookings.map((booking) =>
                        past ? (
                            <PastBookingRow
                                key={booking.id}
                                booking={booking}
                                reviewState={reviewStateOf(booking)}
                                onReview={() => onReview(booking)}
                            />
                        ) : (
                            <BookingRow
                                key={booking.id}
                                booking={booking}
                                onCancelled={() => setCancelledIds((ids) => new Set(ids).add(booking.id))}
                            />
                        ),
                    )}
                </ul>
            )}
        </DataState>
    );
}

/** @param {import("../services/trips.service.js").Booking} booking @returns {string} */
const bookingDetail = (booking) =>
    [booking.trip.driver.name && `Conducteur : ${booking.trip.driver.name}`, plural(booking.seats, "place")]
        .filter(Boolean)
        .join(" · ");

/**
 * A booking to come, or under way: cancel it before the departure, follow it once on the road.
 * @param {object} props
 * @param {import("../services/trips.service.js").Booking} props.booking
 * @param {() => void} props.onCancelled
 */
function BookingRow({ booking, onCancelled }) {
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
    const isOnTheRoad = isActive && isUnderway(trip);

    return (
        <TripRow
            trip={trip}
            detail={bookingDetail(booking)}
            badge={
                <StatusBadge tone={isOnTheRoad ? "primary" : bookingStatus.tone}>
                    {isOnTheRoad ? "En route" : bookingStatus.label}
                </StatusBadge>
            }
        >
            {isOnTheRoad && (
                <Link to={trackingPath(trip.id)} className="button button-primary">
                    Suivre<span className="visually-hidden"> le trajet {route}</span>
                </Link>
            )}
            {isActive && !isOnTheRoad && (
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

/**
 * A booking of a trip that is over: rate its driver, replay the road; nothing to do when one of them was cancelled.
 * @param {object} props
 * @param {import("../services/trips.service.js").Booking} props.booking
 * @param {"pending" | "done" | "unknown" | null} props.reviewState Null when it cannot be rated (cancelled)
 * @param {() => void} props.onReview
 */
function PastBookingRow({ booking, reviewState, onReview }) {
    const { trip } = booking;
    const route = `${trip.originCity} → ${trip.destinationCity}`;
    // The booking, or the whole trip by its driver
    const isCancelled = booking.status === "cancelled" || trip.status === "cancelled";
    const badge = isCancelled ? BOOKING_STATUS.cancelled : (REVIEW_BADGES[reviewState] ?? REVIEW_BADGES.unknown);

    return (
        <TripRow
            trip={trip}
            detail={bookingDetail(booking)}
            badge={<StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
            // Only the participants can replay the road: a cancelled booking keeps the link to the trip
            hasDetailsLink={isCancelled}
        >
            {reviewState === "pending" && (
                <button type="button" className="button button-secondary" onClick={onReview}>
                    Évaluer<span className="visually-hidden"> le trajet {route}</span>
                </button>
            )}
            {!isCancelled && (
                <Link to={trackingPath(trip.id)} className="button button-secondary">
                    Revoir le parcours<span className="visually-hidden"> {route}</span>
                </Link>
            )}
        </TripRow>
    );
}

function PublishedTrips() {
    const { status, data, error, refresh } = useMyTrips();
    const { state } = useLocation();
    // Deleted here: the line is removed rather than reloading the whole list
    const [deletedIds, setDeletedIds] = useState(() => new Set());
    // What has just been done: here, or on the screen that led here (trip edited, or deleted from its page)
    const [notice, setNotice] = useState(state?.notice ?? null);
    const noticeRef = useRef(null);

    // The button pressed is gone: the focus goes to the message, which is then read out
    useEffect(() => {
        if (notice) noticeRef.current?.focus();
    }, [notice]);

    // Under way and to come first, soonest at the top; trips that are over after them, latest first
    const trips = (data ?? [])
        .filter((trip) => !deletedIds.has(trip.id))
        .sort((a, b) => {
            const overA = isOver(a);
            if (overA !== isOver(b)) return overA ? 1 : -1;
            return (overA ? -1 : 1) * a.departureTime.localeCompare(b.departureTime);
        });

    return (
        <>
            {notice && (
                <p ref={noticeRef} tabIndex={-1} className={styles.note}>
                    {notice.text}
                </p>
            )}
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
                            <PublishedTripRow
                                key={trip.id}
                                trip={trip}
                                onDeleted={(done) => {
                                    setDeletedIds((ids) => new Set(ids).add(trip.id));
                                    setNotice(done);
                                }}
                            />
                        ))}
                    </ul>
                )}
            </DataState>
        </>
    );
}

/**
 * A published trip: edit or delete it before the departure, follow it on the road, rate the passengers afterwards.
 * @param {object} props
 * @param {import("../services/trips.service.js").Trip} props.trip
 * @param {(notice: { text: string }) => void} props.onDeleted
 */
function PublishedTripRow({ trip, onDeleted }) {
    const route = `${trip.originCity} → ${trip.destinationCity}`;
    const booked = trip.seatsTotal - trip.seatsLeft;
    const isCancelled = trip.status === "cancelled";
    const badge = isCancelled
        ? { label: "Annulé", tone: "neutral" }
        : isUnderway(trip)
          ? { label: "En route", tone: "primary" }
          : isOver(trip)
            ? { label: "Terminé", tone: "neutral" }
            : { label: "Publié", tone: "primary" };

    return (
        <TripRow
            trip={trip}
            detail={`${plural(booked, "place")} réservée${booked > 1 ? "s" : ""} sur ${trip.seatsTotal}`}
            badge={<StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>}
            hasDetailsLink={!hasTakenPlace(trip)}
        >
            {canBeChanged(trip) && (
                <>
                    <Link to={editTripPath(trip.id)} className="button button-secondary">
                        Modifier<span className="visually-hidden"> le trajet {route}</span>
                    </Link>
                    <DeleteTrip trip={trip} onDeleted={onDeleted} />
                </>
            )}
            {isUnderway(trip) && (
                <Link to={trackingPath(trip.id)} className="button button-primary">
                    Suivre<span className="visually-hidden"> le trajet {route}</span>
                </Link>
            )}
            {hasTakenPlace(trip) && (
                <>
                    {/* The passengers are rated on the page of the trip, where their list is */}
                    <Link to={tripPath(trip.id)} className="button button-secondary">
                        Évaluer les passagers<span className="visually-hidden"> du trajet {route}</span>
                    </Link>
                    <Link to={trackingPath(trip.id)} className="button button-secondary">
                        Revoir le parcours<span className="visually-hidden"> {route}</span>
                    </Link>
                </>
            )}
        </TripRow>
    );
}

/**
 * One line of the lists: date, route, detail, status, link to the trip and extra actions.
 * @param {object} props
 * @param {import("../services/trips.service.js").Trip} props.trip
 * @param {string} props.detail
 * @param {import("react").ReactNode} props.badge
 * @param {boolean} [props.hasDetailsLink] Default true
 * @param {import("react").ReactNode} [props.children] Extra actions
 */
function TripRow({ trip, detail, badge, hasDetailsLink = true, children }) {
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
                {hasDetailsLink && (
                    <Link to={tripPath(trip.id)} className="button button-secondary">
                        Détails<span className="visually-hidden"> du trajet {route}</span>
                    </Link>
                )}
                {children}
            </div>
        </li>
    );
}
