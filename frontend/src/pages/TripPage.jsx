import { useState } from "react";
import { Link, useParams } from "react-router";
import { Avatar } from "../components/Avatar.jsx";
import { DataState } from "../components/DataState.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { StatusBadge } from "../components/StatusBadge.jsx";
import { TripRoute } from "../components/TripRoute.jsx";
import { formatLongDay, formatShortName, plural, toDateInputValue } from "../format.js";
import { useAuth } from "../hooks/useAuth.js";
import { useTrip, useTripPassengers } from "../hooks/useTrips.js";
import { ROUTES } from "../routes.js";
import { toSearchQuery } from "../searchQuery.js";
import { BookingPanel } from "./BookingPanel.jsx";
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
                    </section>

                    <section className={styles.card} aria-labelledby="driver-name">
                        <div className={styles.driver}>
                            <Avatar person={trip.driver} />
                            <div>
                                <p className={styles.eyebrow}>Conducteur</p>
                                <h2 id="driver-name" className={styles.driverName}>
                                    {formatShortName(trip.driver)}
                                </h2>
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
 * Passengers of the trip, for its driver only (`GET /trips/:id/bookings`).
 * @param {{ trip: import("../services/trips.service.js").Trip }} props
 */
function Passengers({ trip }) {
    const { status, data: passengers, error, refresh } = useTripPassengers(trip.id);
    const booked = trip.seatsTotal - trip.seatsLeft;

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
                    <ul className={styles.passengers}>
                        {passengers?.map((passenger) => (
                            <li key={passenger.bookingId} className={styles.passenger}>
                                <Avatar person={passenger} tone="warm" size="sm" />
                                <span>
                                    {formatShortName(passenger)} · {plural(passenger.seats, "place")}
                                </span>
                                {passenger.status === "pending" && <StatusBadge tone="warning">En attente</StatusBadge>}
                            </li>
                        ))}
                    </ul>
                )}
            </DataState>
        </section>
    );
}
