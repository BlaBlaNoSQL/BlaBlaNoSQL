import { APP_NAME } from "../config.js";
import styles from "./Footer.module.css";

export function Footer() {
    return (
        <footer className={styles.footer}>
            <p className="container">{APP_NAME} — Projet BUT3 · React · Express · Cassandra</p>
        </footer>
    );
}
