import { DataState } from "../components/DataState.jsx";
import { RatingSummary } from "../components/RatingSummary.jsx";
import { StarIcon } from "../components/StarIcon.jsx";
import { formatShortDay } from "../format.js";
import { useUserRating, useUserReviews } from "../hooks/useReviews.js";
import { describeTripError } from "./tripErrors.js";
import styles from "./ProfileRating.module.css";

/** Latest reviews shown under the average. */
const LATEST_REVIEWS = 5;

/** Who wrote a review: the contract gives the role of the author on the trip, not their name. */
const AUTHORS = { passager: "Par un passager", conducteur: "Par un conducteur" };

/**
 * Average rating of the person logged in, and the latest reviews they received (`GET /users/:id/rating` and
 * `GET /users/:id/reviews`). Part of the profile screen.
 * @param {{ userId: string }} props
 */
export function ProfileRating({ userId }) {
    const rating = useUserRating(userId);
    const reviews = useUserReviews(userId);

    return (
        <section className={styles.card} aria-labelledby="rating-title">
            <h2 id="rating-title" className={styles.title}>
                Ma note
            </h2>
            <DataState
                status={rating.status}
                loadingLabel="Chargement de votre note…"
                errorMessage={rating.error && describeTripError(rating.error, "Votre note n'a pas pu être chargée.")}
                onRetry={rating.refresh}
                placeholders={1}
            >
                {rating.data && (
                    <div className={styles.average}>
                        <RatingSummary rating={rating.data} size="lg" />
                        <p className={styles.muted}>
                            {rating.data.count === 0
                                ? "Après un trajet, les autres participants peuvent vous noter : votre note apparaîtra ici."
                                : "Moyenne des notes données par les personnes avec qui vous avez voyagé."}
                        </p>
                    </div>
                )}
            </DataState>

            {rating.data?.count > 0 && (
                <>
                    <h3 className={styles.subtitle}>Derniers avis reçus</h3>
                    <DataState
                        status={reviews.status}
                        loadingLabel="Chargement des avis…"
                        errorMessage={
                            reviews.error && describeTripError(reviews.error, "Les avis n'ont pas pu être chargés.")
                        }
                        onRetry={reviews.refresh}
                        placeholders={2}
                    >
                        <ul className={styles.reviews}>
                            {reviews.data?.slice(0, LATEST_REVIEWS).map((review) => (
                                <li key={review.id} className={styles.review}>
                                    <p className={styles.reviewHead}>
                                        <span className={styles.stars} aria-hidden="true">
                                            {[1, 2, 3, 4, 5].map((value) => (
                                                <StarIcon key={value} isFilled={value <= review.rating} />
                                            ))}
                                        </span>
                                        <span className={styles.reviewRating}>{review.rating} sur 5</span>
                                        <span className={styles.muted}>
                                            {AUTHORS[review.authorRole] ?? "Par un participant"},{" "}
                                            {formatShortDay(review.createdAt).toLowerCase()}
                                        </span>
                                    </p>
                                    {review.comment && <p className={styles.comment}>{review.comment}</p>}
                                </li>
                            ))}
                        </ul>
                    </DataState>
                </>
            )}
        </section>
    );
}
