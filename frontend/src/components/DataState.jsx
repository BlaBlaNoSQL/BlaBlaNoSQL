import { FormAlert } from "./FormAlert.jsx";
import styles from "./DataState.module.css";

/**
 * Shows the loading and error states of data read from the API, then the content once it has arrived.
 * @param {object} props
 * @param {"loading" | "success" | "error"} props.status
 * @param {string} props.loadingLabel Read by screen readers while loading, e.g. "Chargement des trajets…"
 * @param {string | null} [props.errorMessage] In French, shown when status is "error"
 * @param {() => void} props.onRetry Called by the "Réessayer" button
 * @param {number} [props.placeholders] Number of grey blocks shown while loading, to keep the layout. Default 3
 * @param {import("react").ReactNode} props.children Shown when status is "success"
 */
export function DataState({ status, loadingLabel, errorMessage, onRetry, placeholders = 3, children }) {
    if (status === "loading") {
        return (
            <div role="status" className={styles.loading}>
                <span className="visually-hidden">{loadingLabel}</span>
                {Array.from({ length: placeholders }, (_, index) => (
                    <span key={index} className={styles.placeholder} aria-hidden="true" />
                ))}
            </div>
        );
    }
    if (status === "error") {
        return (
            <div className={styles.error}>
                <FormAlert message={errorMessage} />
                <button type="button" className="button button-secondary" onClick={onRetry}>
                    Réessayer
                </button>
            </div>
        );
    }
    return children;
}

/**
 * Message of an empty list, with what to do next.
 * @param {object} props
 * @param {string} props.title
 * @param {import("react").ReactNode} [props.children] Explanation and action
 */
export function EmptyState({ title, children }) {
    return (
        <div className={styles.empty}>
            <p className={styles.emptyTitle}>{title}</p>
            {children}
        </div>
    );
}
