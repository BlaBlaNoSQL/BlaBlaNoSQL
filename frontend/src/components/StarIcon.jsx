import styles from "./StarIcon.module.css";

/**
 * One star of a rating. Decorative: the rating is always written in words next to the stars.
 * @param {object} props
 * @param {boolean} props.isFilled
 * @param {"sm" | "lg"} [props.size] Default "sm"
 */
export function StarIcon({ isFilled, size = "sm" }) {
    return (
        <svg
            viewBox="0 0 24 24"
            className={`${styles.star} ${styles[size]} ${isFilled ? styles.filled : ""}`}
            aria-hidden="true"
            focusable="false"
        >
            <path
                d="M12 2.8l2.84 5.76 6.36.92-4.6 4.49 1.08 6.33L12 17.31l-5.68 2.99 1.08-6.33-4.6-4.49 6.36-.92z"
                strokeLinejoin="round"
                strokeWidth="1.5"
            />
        </svg>
    );
}
