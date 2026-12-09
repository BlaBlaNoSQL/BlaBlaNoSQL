import { formatTime } from "../format.js";
import styles from "./TripRoute.module.css";

/**
 * Departure time and the two cities of a trip. Departure and arrival differ by their shape (empty and full circle)
 * and by a hidden word, never by colour alone.
 * @param {object} props
 * @param {Pick<import("../services/trips.service.js").Trip, "departureTime" | "originCity" | "destinationCity">} props.trip
 * @param {"md" | "lg"} [props.size] "lg" on the trip page. Default "md"
 * @param {string} [props.className]
 */
export function TripRoute({ trip, size = "md", className = "" }) {
    return (
        <div className={`${styles.route} ${styles[size]} ${className}`}>
            <p className={styles.time}>
                <span className="visually-hidden">Départ à </span>
                <time dateTime={trip.departureTime}>{formatTime(trip.departureTime)}</time>
            </p>
            <ul className={styles.stops}>
                <li className={styles.stop}>
                    <span className={`${styles.marker} ${styles.origin}`} aria-hidden="true" />
                    <span className="visually-hidden">Départ : </span>
                    {trip.originCity}
                </li>
                <li className={styles.stop}>
                    <span className={`${styles.marker} ${styles.destination}`} aria-hidden="true" />
                    <span className="visually-hidden">Arrivée : </span>
                    {trip.destinationCity}
                </li>
            </ul>
        </div>
    );
}
