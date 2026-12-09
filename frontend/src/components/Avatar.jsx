import styles from "./Avatar.module.css";

/** @param {string} word @returns {string} First letter, in capital */
const firstLetter = (word) => Array.from(word)[0]?.toUpperCase() ?? "";

/**
 * Round badge with a person's initials. Decorative: the name is always written next to it.
 * @param {object} props
 * @param {{ firstName: string, lastName: string }} props.person
 * @param {"primary" | "warm"} [props.tone] "warm" for passengers, as on mock-up 03. Default "primary"
 * @param {"md" | "sm"} [props.size] Default "md"
 */
export function Avatar({ person, tone = "primary", size = "md" }) {
    return (
        <span className={`${styles.avatar} ${styles[tone]} ${styles[size]}`} aria-hidden="true">
            {firstLetter(person.firstName)}
            {firstLetter(person.lastName)}
        </span>
    );
}
