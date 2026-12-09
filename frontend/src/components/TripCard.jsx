import { Link } from "react-router";
import { formatPrice, formatSeatsLeft, formatTime } from "../format.js";
import { tripPath } from "../routes.js";
import { Avatar } from "./Avatar.jsx";
import { TripRoute } from "./TripRoute.jsx";
import styles from "./TripCard.module.css";

/**
 * A trip in a list of search results (mock-up 02). The whole card opens the trip: one link, in the heading,
 * stretched over the card.
 * @param {object} props
 * @param {import("../services/trips.service.js").Trip} props.trip
 */
export function TripCard({ trip }) {
    const isFull = trip.seatsLeft === 0;

    return (
        <article className={isFull ? `${styles.card} ${styles.full}` : styles.card}>
            <h3 className={styles.heading}>
                <Link to={tripPath(trip.id)} className={styles.link}>
                    <span className="visually-hidden">
                        {`Trajet ${trip.originCity} vers ${trip.destinationCity}, départ à ${formatTime(trip.departureTime)}`}
                    </span>
                </Link>
            </h3>

            <TripRoute trip={trip} className={styles.route} />

            <div className={styles.driver}>
                <Avatar name={trip.driver.name} />
                <p>
                    <span className="visually-hidden">Conducteur : </span>
                    {trip.driver.name ?? "Nom non communiqué"}
                </p>
            </div>

            <div className={styles.offer}>
                <p className={styles.price}>
                    {formatPrice(trip.price)}
                    <span className="visually-hidden"> par place</span>
                </p>
                <p className={isFull ? styles.fullLabel : styles.seats}>{formatSeatsLeft(trip.seatsLeft)}</p>
            </div>
        </article>
    );
}
