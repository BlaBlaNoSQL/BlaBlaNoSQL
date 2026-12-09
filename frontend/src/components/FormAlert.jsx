import { ErrorIcon } from "./ErrorIcon.jsx";
import styles from "./FormAlert.module.css";

/**
 * Message about the whole form (a refused login, an API that does not answer…). Nothing is rendered without a message.
 * @param {object} props
 * @param {string | null} props.message In French, written for the person using the form
 * @param {import("react").ReactNode} [props.children] What to do next, e.g. a link
 */
export function FormAlert({ message, children }) {
    if (!message) return null;
    return (
        <div role="alert" className={styles.alert}>
            <ErrorIcon />
            <p>
                {message}
                {children}
            </p>
        </div>
    );
}
