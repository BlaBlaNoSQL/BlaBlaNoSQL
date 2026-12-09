import { useId } from "react";
import { ErrorIcon } from "./ErrorIcon.jsx";
import styles from "./TextField.module.css";

/**
 * Drop-down list with its visible label, styled like TextField. Not controlled: read it with `FormData` on submit.
 * @param {object} props
 * @param {string} props.label Visible label, in French
 * @param {string} props.name Name of the field, key of its value in `FormData`
 * @param {{ value: string, label: string }[]} props.options
 * @param {string | null} [props.error] Message under the field, saying how to fix it
 * @param {import("react").SelectHTMLAttributes<HTMLSelectElement>} [props.selectProps] `defaultValue`…
 */
export function SelectField({ label, name, options, error, ...selectProps }) {
    const id = useId();
    const errorId = `${id}-error`;

    return (
        <div className={styles.field}>
            <label htmlFor={id} className={styles.label}>
                {label}
            </label>
            <select
                {...selectProps}
                id={id}
                name={name}
                className={styles.input}
                aria-invalid={error ? "true" : undefined}
                aria-describedby={error ? errorId : undefined}
            >
                {options.map((option) => (
                    <option key={option.value} value={option.value}>
                        {option.label}
                    </option>
                ))}
            </select>
            {error && (
                <p id={errorId} className={styles.error}>
                    <ErrorIcon />
                    {error}
                </p>
            )}
        </div>
    );
}
