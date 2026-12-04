import { useId } from "react";
import { ErrorIcon } from "./ErrorIcon.jsx";
import styles from "./TextField.module.css";

/**
 * Text field with its visible label and, when `error` is set, a message under the field.
 * The input is not controlled: read it with `FormData` on submit.
 * @param {object} props
 * @param {string} props.label Visible label, in French
 * @param {string} props.name Name of the field, key of its value in `FormData`
 * @param {string | null} [props.error] Message under the field, saying how to fix it
 * @param {import("react").InputHTMLAttributes<HTMLInputElement>} [props.inputProps] `type`, `autoComplete`, `placeholder`…
 */
export function TextField({ label, name, error, ...inputProps }) {
    const id = useId();
    const errorId = `${id}-error`;

    return (
        <div className={styles.field}>
            <label htmlFor={id} className={styles.label}>
                {label}
            </label>
            <input
                {...inputProps}
                id={id}
                name={name}
                className={styles.input}
                aria-invalid={error ? "true" : undefined}
                aria-describedby={error ? errorId : undefined}
            />
            {error && (
                <p id={errorId} className={styles.error}>
                    <ErrorIcon />
                    {error}
                </p>
            )}
        </div>
    );
}
