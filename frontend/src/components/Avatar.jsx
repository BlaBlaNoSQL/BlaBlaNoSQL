import styles from "./Avatar.module.css";

/** @param {string | null} name @returns {string} First letters of its first two words, e.g. "TR" for "Thomas R." */
const initialsOf = (name) =>
    (name ?? "")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((word) => Array.from(word)[0].toUpperCase())
        .join("");

/**
 * Round badge with a person's initials. Decorative: the name is always written next to it.
 * @param {object} props
 * @param {string | null} props.name Empty badge when the name is unknown
 * @param {"primary" | "warm"} [props.tone] "warm" for passengers, as on mock-up 03. Default "primary"
 * @param {"md" | "sm"} [props.size] Default "md"
 */
export function Avatar({ name, tone = "primary", size = "md" }) {
    return (
        <span className={`${styles.avatar} ${styles[tone]} ${styles[size]}`} aria-hidden="true">
            {initialsOf(name)}
        </span>
    );
}
