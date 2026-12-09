import { useEffect, useId, useRef, useState } from "react";
import styles from "./ConfirmAction.module.css";

/**
 * An action that cannot be undone, in two steps: the first press asks, the second one confirms, "keep" goes back.
 * The focus follows the question, then comes back on the action when the person changes their mind.
 * @param {object} props
 * @param {string} props.label Visible text of the action, e.g. "Annuler la réservation"
 * @param {string} [props.context] Read by screen readers after the label, e.g. "la réservation Limoges → Bordeaux"
 * @param {string} props.question e.g. "Annuler cette réservation ?"
 * @param {string} props.confirmLabel e.g. "Oui, annuler"
 * @param {string} props.keepLabel e.g. "Non, la garder"
 * @param {string} props.busyLabel Shown while the action runs, e.g. "Annulation…"
 * @param {boolean} props.isBusy
 * @param {() => void} props.onConfirm
 */
export function ConfirmAction({ label, context, question, confirmLabel, keepLabel, busyLabel, isBusy, onConfirm }) {
    const [isAsking, setIsAsking] = useState(false);
    const hasToggled = useRef(false);
    const actionRef = useRef(null);
    const confirmRef = useRef(null);
    const questionId = useId();

    useEffect(() => {
        if (hasToggled.current) (isAsking ? confirmRef : actionRef).current?.focus();
    }, [isAsking]);

    const toggle = (value) => {
        hasToggled.current = true;
        setIsAsking(value);
    };

    if (!isAsking) {
        return (
            <button ref={actionRef} type="button" className={styles.action} onClick={() => toggle(true)}>
                {label}
                {context && <span className="visually-hidden"> {context}</span>}
            </button>
        );
    }

    // aria-disabled rather than disabled while busy: a disabled button would drop the focus
    return (
        <div role="group" aria-labelledby={questionId} className={styles.confirm}>
            <p id={questionId} className={styles.question}>
                {question}
            </p>
            <div className={styles.buttons}>
                <button
                    ref={confirmRef}
                    type="button"
                    className={styles.yes}
                    aria-disabled={isBusy}
                    onClick={() => !isBusy && onConfirm()}
                >
                    {isBusy ? busyLabel : confirmLabel}
                </button>
                <button
                    type="button"
                    className="button button-secondary"
                    aria-disabled={isBusy}
                    onClick={() => !isBusy && toggle(false)}
                >
                    {keepLabel}
                </button>
            </div>
        </div>
    );
}
