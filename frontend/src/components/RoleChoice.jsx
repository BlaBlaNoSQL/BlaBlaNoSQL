import styles from "./RoleChoice.module.css";

/** The two roles a person can choose when signing up (docs/securite/jwt.md: never "admin"). */
const CHOICES = [
    { value: "passager", label: "Voyager" },
    { value: "conducteur", label: "Conduire" },
];

/**
 * Choice between travelling (role `passager`) and driving (role `conducteur`).
 * The first choice is selected by default. Read the value with `FormData` under the name `name`.
 * @param {{ name: string }} props
 */
export function RoleChoice({ name }) {
    return (
        <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>Je souhaite surtout…</legend>
            <div className={styles.choices}>
                {CHOICES.map(({ value, label }, index) => (
                    <label key={value} className={styles.choice}>
                        <input
                            type="radio"
                            name={name}
                            value={value}
                            defaultChecked={index === 0}
                            className={styles.radio}
                        />
                        {label}
                    </label>
                ))}
            </div>
        </fieldset>
    );
}
