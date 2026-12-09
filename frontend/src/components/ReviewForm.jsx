import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { describeTripError } from "../pages/tripErrors.js";
import * as reviewsService from "../services/reviews.service.js";
import { ErrorIcon } from "./ErrorIcon.jsx";
import { FormAlert } from "./FormAlert.jsx";
import { StarIcon } from "./StarIcon.jsx";
import styles from "./ReviewForm.module.css";

const STARS = [1, 2, 3, 4, 5];

/**
 * Rating of another participant after a trip (panel "Évaluation en attente" of mock-ups 06 and 06b): one to five
 * stars, written in words next to them, and an optional comment. The API checks that the person took part in the
 * trip and has not rated this person yet.
 * The tags of the mock-up ("Ponctuelle", "Conduite sûre"…) are left out: the contract has no field for them.
 * @param {object} props
 * @param {string} props.tripId
 * @param {string} props.targetUserId Person rated
 * @param {string} props.question e.g. "Comment s'est passé votre trajet avec Sarah L. ?"
 * @param {string} props.targetLabel e.g. "Sarah L.", or "votre conducteur" when the name is unknown
 * @param {() => void} props.onSent The review is sent (or the API says it already was); the thanks stay on screen
 * @param {() => void} props.onClose "Continuer" pressed after the thanks
 * @param {import("react").ReactNode} [props.avatar] Shown before the question
 * @param {import("react").ReactNode} [props.children] What the trip was, under the question
 */
export function ReviewForm({ tripId, targetUserId, question, targetLabel, onSent, onClose, avatar, children }) {
    const { getToken } = useAuth();
    const id = useId();
    const [rating, setRating] = useState(0);
    const [ratingError, setRatingError] = useState(null);
    const [isSent, setIsSent] = useState(false);
    const firstStarRef = useRef(null);
    const sentRef = useRef(null);

    const send = useFormSubmit(async (comment) => {
        try {
            await reviewsService.createReview(getToken(), tripId, { targetUserId, rating, comment });
        } catch (error) {
            // Rated in another tab, or before the list knew it: the review exists, which is what was asked
            if (error?.code !== "ALREADY_REVIEWED") throw error;
        }
        setIsSent(true);
        onSent();
    });

    // The form disappears: the focus goes to the message that replaces it, which is then read out
    useEffect(() => {
        if (isSent) sentRef.current?.focus();
    }, [isSent]);

    if (isSent) {
        return (
            <div ref={sentRef} tabIndex={-1} className={styles.sent}>
                <p className={styles.sentTitle}>Merci, votre évaluation est envoyée</p>
                <p>Elle compte maintenant dans la note de {withPeriod(targetLabel)}</p>
                <button type="button" className="button button-secondary" onClick={onClose}>
                    Continuer
                </button>
            </div>
        );
    }

    const handleSubmit = (event) => {
        event.preventDefault();
        if (rating === 0) {
            setRatingError("Choisissez une note, de 1 à 5 étoiles.");
            firstStarRef.current?.focus();
            return;
        }
        setRatingError(null);
        send.submit(String(new FormData(event.currentTarget).get("comment") ?? ""));
    };

    return (
        <form noValidate onSubmit={handleSubmit} className={styles.form} aria-labelledby={`${id}-question`}>
            <div className={styles.head}>
                {avatar}
                <div>
                    <h2 id={`${id}-question`} className={styles.question}>
                        {question}
                    </h2>
                    {children}
                </div>
            </div>

            <fieldset
                className={styles.stars}
                aria-invalid={ratingError ? "true" : undefined}
                aria-describedby={ratingError ? `${id}-rating-error` : undefined}
            >
                <legend className={styles.label}>Votre note</legend>
                <div className={styles.starRow}>
                    {STARS.map((value) => (
                        <span key={value} className={styles.starChoice}>
                            <input
                                ref={value === 1 ? firstStarRef : undefined}
                                type="radio"
                                name="rating"
                                id={`${id}-star-${value}`}
                                value={value}
                                checked={rating === value}
                                onChange={() => {
                                    setRating(value);
                                    setRatingError(null);
                                }}
                                className={styles.starInput}
                            />
                            <label htmlFor={`${id}-star-${value}`} className={styles.starLabel}>
                                <StarIcon isFilled={value <= rating} size="lg" />
                                <span className="visually-hidden">
                                    {value} {value === 1 ? "étoile" : "étoiles"} sur 5
                                </span>
                            </label>
                        </span>
                    ))}
                    {/* The stars alone are not enough to read the rating (maquettes.md §5) */}
                    <span className={styles.ratingText} aria-hidden="true">
                        {rating > 0 ? `${rating} sur 5` : "Aucune note"}
                    </span>
                </div>
                {ratingError && (
                    <p id={`${id}-rating-error`} className={styles.error}>
                        <ErrorIcon />
                        {ratingError}
                    </p>
                )}
            </fieldset>

            <div className={styles.field}>
                <label htmlFor={`${id}-comment`} className={styles.label}>
                    Commentaire (facultatif)
                </label>
                <textarea
                    id={`${id}-comment`}
                    name="comment"
                    rows={3}
                    maxLength={reviewsService.COMMENT_MAX_LENGTH}
                    placeholder="Partagez votre expérience…"
                    className={styles.textarea}
                    aria-describedby={`${id}-comment-hint`}
                />
                <p id={`${id}-comment-hint`} className={styles.hint}>
                    {reviewsService.COMMENT_MAX_LENGTH} caractères au plus. Il sera visible sur le profil de{" "}
                    {withPeriod(targetLabel)}
                </p>
            </div>

            <FormAlert
                message={
                    send.status === "error"
                        ? describeTripError(send.error, "L'évaluation n'a pas pu être envoyée. Réessayez.")
                        : null
                }
            />

            <button
                type="submit"
                className="button button-primary"
                // aria-disabled: a disabled button would drop the focus; a second press is ignored anyway
                aria-disabled={send.status === "loading"}
            >
                {send.status === "loading" ? "Envoi en cours…" : "Envoyer l'évaluation"}
            </button>
        </form>
    );
}

/** Ends a sentence on a name, which may already end with a period ("Sarah L."). @param {string} text */
const withPeriod = (text) => (text.endsWith(".") ? text : `${text}.`);
