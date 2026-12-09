import { formatRating } from "../format.js";
import { StarIcon } from "./StarIcon.jsx";
import styles from "./RatingSummary.module.css";

/**
 * Average rating of a person, written "4,8 · 32 avis" as on mock-ups 02 and 03, after a star.
 * @param {object} props
 * @param {import("../services/reviews.service.js").Rating} props.rating
 * @param {"sm" | "lg"} [props.size] "lg" shows the five stars, for the profile. Default "sm"
 */
export function RatingSummary({ rating, size = "sm" }) {
    if (rating.count === 0 || rating.average === null) {
        return <p className={`${styles.summary} ${styles.empty}`}>Pas encore d'avis</p>;
    }

    const stars = size === "lg" ? [1, 2, 3, 4, 5] : [1];
    return (
        <p className={`${styles.summary} ${styles[size]}`}>
            <span className={styles.stars}>
                {stars.map((value) => (
                    <StarIcon key={value} isFilled={size === "sm" || value <= Math.round(rating.average)} size={size} />
                ))}
            </span>
            <span className={styles.value}>
                {formatRating(rating.average)}
                <span className="visually-hidden"> sur 5</span>
            </span>
            <span aria-hidden="true">·</span>
            {/* "avis" does not take an "s" in the plural */}
            <span className={styles.count}>{rating.count} avis</span>
        </p>
    );
}
