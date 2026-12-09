import styles from "./StatusBadge.module.css";

/**
 * Short status written in a pill ("Confirmée", "En attente", "2 places restantes"…).
 * The text carries the meaning: the colour only repeats it.
 * @param {object} props
 * @param {"primary" | "warning" | "neutral"} [props.tone] Default "primary"
 * @param {import("react").ReactNode} props.children
 */
export function StatusBadge({ tone = "primary", children }) {
    return <span className={`${styles.badge} ${styles[tone]}`}>{children}</span>;
}
