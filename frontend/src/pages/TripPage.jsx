import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Avatar } from "../components/Avatar.jsx";
import { DataState } from "../components/DataState.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { RatingSummary } from "../components/RatingSummary.jsx";
import { ReviewForm } from "../components/ReviewForm.jsx";
import { StatusBadge } from "../components/StatusBadge.jsx";
import { TripRoute } from "../components/TripRoute.jsx";
import { formatLongDay, formatShortName, plural, toDateInputValue } from "../format.js";
import { useAuth } from "../hooks/useAuth.js";
import { useReviewsWrittenByMe, useUserRating } from "../hooks/useReviews.js";
import { useTrip, useTripPassengers } from "../hooks/useTrips.js";
import { PUBLISHED_TRIPS_PATH, ROUTES, editTripPath, trackingPath } from "../routes.js";
import { toSearchQuery } from "../searchQuery.js";
import { reviewKey } from "../services/reviews.service.js";
import { canBeChanged, hasTakenPlace, isUnderway } from "../tripStatus.js";
import { BookingPanel } from "./BookingPanel.jsx";
import { DeleteTrip } from "./DeleteTrip.jsx";
import { describeTripError } from "./tripErrors.js";
import styles from "./TripPage.module.css";

/** Page of a trip (mock-ups 03 and 03b): route, driver, booking; the driver of the trip also sees the passengers. */
export function TripPage() {
    const { tripId } = useParams();
    const { status, data, error, refresh } = useTrip(tripId);

    return (
        <div className={`container ${styles.page}`}>
            <DataState
                status={status}
                loadingLabel="Chargement du trajet…"
                errorMessage={error && describeTripError(error, "Le trajet n'a pas pu être chargé. Réessayez.")}
                onRetry={refresh}
                placeholders={2}
            >
                {data && <TripDetails key={data.id} initialTrip={data} />}
            </DataState>
            {status === "error" && <PageTitle title="Trajet introuvable" className="visually-hidden" />}
        </div>
    );
}

/** @param {{ initialTrip: import("../services/trips.service.js").Trip }} props */
function TripDetails({ initialTrip }) {
    const { user } = useAuth();
    const navigate = useNavigate();
    // Booking or cancelling changes the seats left: the panel hands back the updated trip
    const [trip, setTrip] = useState(initialTrip);
    const isOwnTrip = user?.id === trip.driver.id;
    const searchAgain = toSearchQuery({
        from: trip.originCity,
        to: trip.destinationCity,
        date: toDateInputValue(new Date(trip.departureTime)),
    });

    return (
        <>
            <Link to={`${ROUTES.search}?${searchAgain}`} className={styles.back}>
                <span aria-hidden="true">←</span> Autres trajets ce jour-là
            </Link>
            <PageTitle title={`${trip.originCity} → ${trip.destinationCity}`} className={styles.title}>
                <span className="visually-hidden">
                    {trip.originCity} vers {trip.destinationCity},{" "}
                </span>
                {formatLongDay(trip.departureTime)}
            </PageTitle>

            <div className={styles.layout}>
                <div className={styles.main}>
                    <section className={styles.card} aria-label="Itinéraire">
                        <TripRoute trip={trip} size="lg" />
                        {/* Only the participants can follow it: the page knows it for the driver only */}
                        {isOwnTrip && (isUnderway(trip) || hasTakenPlace(trip)) && (
                            <Link to={trackingPath(trip.id)} className={`button button-secondary ${styles.follow}`}>
                                {isUnderway(trip) ? "Suivre le trajet" : "Revoir le parcours"}
                            </Link>
                        )}
                        {isOwnTrip && canBeChanged(trip) && (
                            <div className={styles.ownerActions}>
                                <Link to={editTripPath(trip.id)} className="button button-secondary">
                                    Modifier<span className="visually-hidden"> le trajet</span>
                                </Link>
                                <DeleteTrip
                                    trip={trip}
                                    // This page has nothing left to show: the list gives the focus to the message
                                    onDeleted={(notice) =>
                                        navigate(PUBLISHED_TRIPS_PATH, {
                                            replace: true,
                                            state: { keepFocus: true, notice },
                                        })
                                    }
                                />
                            </div>
                        )}
                    </section>

                    <section className={styles.card} aria-labelledby="driver-name">
                        <div className={styles.driver}>
                            <Avatar name={trip.driver.name} />
                            <div>
                                <p className={styles.eyebrow}>Conducteur</p>
                                <h2 id="driver-name" className={styles.driverName}>
                                    {trip.driver.name ?? "Nom non communiqué"}
                                </h2>
                                {trip.driver.rating ? (
                                    <RatingSummary rating={trip.driver.rating} />
                                ) : (
                                    trip.driver.id && <DriverRating userId={trip.driver.id} />
                                )}
                            </div>
                        </div>
                        <ul className={styles.tags} aria-label="Préférences du trajet">
                            <li className={styles.tag}>{trip.smoking ? "Fumeur" : "Non-fumeur"}</li>
                            <li className={styles.tag}>{trip.pets ? "Animaux acceptés" : "Pas d'animaux"}</li>
                            <li className={styles.tag}>{plural(trip.seatsTotal, "place")} au total</li>
                        </ul>
                    </section>

                    {isOwnTrip && <Passengers trip={trip} />}
                </div>

                <BookingPanel trip={trip} onTripChange={setTrip} />
            </div>
        </>
    );
}

/**
 * Average rating of the driver, read apart: `GET /trips/:id` does not give it. The page stays whole without it, so
 * nothing is shown while it loads or if it fails.
 * @param {{ userId: string }} props
 */
function DriverRating({ userId }) {
    const { status, data } = useUserRating(userId);
    return status === "success" ? <RatingSummary rating={data} /> : null;
}

/**
 * Passengers of the trip, for its driver only (`GET /trips/:id/bookings`). Once the trip is over, the driver rates
 * each of them.
 * @param {{ trip: import("../services/trips.service.js").Trip }} props
 */
function Passengers({ trip }) {
    const { status, data: passengers, error, refresh } = useTripPassengers(trip.id);
    const booked = trip.seatsTotal - trip.seatsLeft;
    const canRate = hasTakenPlace(trip);
    const written = useReviewsWrittenByMe(canRate ? (passengers ?? []).map((passenger) => passenger.userId) : []);
    // Sent from this page: known at once, without reading the reviews again
    const [sentKeys, setSentKeys] = useState(() => new Set());
    const [ratedId, setRatedId] = useState(null);
    const formRef = useRef(null);
    const rated = passengers?.find((passenger) => passenger.userId === ratedId) ?? null;

    // "Évaluer" pressed: the focus goes to the form, under the list
    useEffect(() => {
        if (ratedId) formRef.current?.focus();
    }, [ratedId]);

    /** @returns {"pending" | "done" | "unknown"} */
    const reviewStateOf = (passenger) => {
        const key = reviewKey(trip.id, passenger.userId);
        if (sentKeys.has(key) || written.data?.reviewed.has(key)) return "done";
        return written.status === "success" && !written.data.unread.has(passenger.userId) ? "pending" : "unknown";
    };

    return (
        <section className={styles.card} aria-labelledby="passengers-title">
            <h2 id="passengers-title" className={styles.cardTitle}>
                Passagers ({booked} / {trip.seatsTotal})
            </h2>
            <DataState
                status={status}
                loadingLabel="Chargement des passagers…"
                errorMessage={error && describeTripError(error, "La liste des passagers n'a pas pu être chargée.")}
                onRetry={refresh}
                placeholders={1}
            >
                {passengers?.length === 0 ? (
                    <p className={styles.muted}>Personne n'a encore réservé ce trajet.</p>
                ) : (
                    <ul className={canRate ? `${styles.passengers} ${styles.passengersToRate}` : styles.passengers}>
                        {passengers?.map((passenger) => (
                            <li key={passenger.bookingId} className={styles.passenger}>
                                <Avatar name={formatShortName(passenger)} tone="warm" size="sm" />
                                <span className={styles.passengerName}>
                                    {formatShortName(passenger)} · {plural(passenger.seats, "place")}
                                </span>
                                {canRate && reviewStateOf(passenger) === "done" && (
                                    <StatusBadge tone="neutral">Évalué</StatusBadge>
                                )}
                                {canRate && reviewStateOf(passenger) === "pending" && (
                                    <button
                                        type="button"
                                        className="button button-secondary"
                                        aria-expanded={ratedId === passenger.userId}
                                        onClick={() => setRatedId(passenger.userId)}
                                    >
                                        Évaluer<span className="visually-hidden"> {formatShortName(passenger)}</span>
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </DataState>
            {rated && (
                <div ref={formRef} tabIndex={-1} className={styles.review}>
                    <ReviewForm
                        key={rated.userId}
                        tripId={trip.id}
                        targetUserId={rated.userId}
                        question={`Comment s'est passé le trajet avec ${formatShortName(rated)} ?`}
                        targetLabel={formatShortName(rated)}
                        onSent={() => setSentKeys((keys) => new Set(keys).add(reviewKey(trip.id, rated.userId)))}
                        onClose={() => setRatedId(null)}
                        avatar={<Avatar name={formatShortName(rated)} tone="warm" />}
                    />
                </div>
            )}
        </section>
    );
}
