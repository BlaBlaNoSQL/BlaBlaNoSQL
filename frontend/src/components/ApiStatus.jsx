import { useHealth } from "../hooks/useHealth.js";
import styles from "./ApiStatus.module.css";

/** Display names of the databases, by the key the API uses. An unknown key is shown as it comes. */
const SERVICE_LABELS = { cassandra: "Cassandra", redis: "Redis", mongodb: "MongoDB" };

const ERROR_MESSAGES = {
    API_URL_MISSING:
        "L'adresse de l'API n'est pas configurée. Renseignez VITE_API_URL dans le fichier .env, puis relancez le site.",
    NETWORK_ERROR: "L'API ne répond pas. Vérifiez qu'elle est démarrée, puis réessayez.",
    TIMEOUT: "L'API met trop de temps à répondre. Réessayez dans un instant.",
};

const timeFormat = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/**
 * @param {{ code?: string, status?: number | null }} error
 * @returns {string} What went wrong and what to do, in French
 */
function describeError(error) {
    if (ERROR_MESSAGES[error.code]) return ERROR_MESSAGES[error.code];
    const detail = error.status ? ` (code ${error.status})` : "";
    return `L'API a renvoyé une erreur${detail}. Réessayez dans un instant.`;
}

/**
 * One line of the panel. The state is written out and drawn as a shape, never given by the colour alone.
 * @param {{ label: string, isUp: boolean }} props
 */
function ServiceState({ label, isUp }) {
    return (
        <li className={styles.service}>
            <span className={isUp ? styles.iconUp : styles.iconDown}>
                <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
                    <path
                        d={isUp ? "M4 9.5l3.5 3.5L14 5.5" : "M5 5l8 8M13 5l-8 8"}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </svg>
            </span>
            <span className={styles.serviceText}>
                <span className={styles.serviceName}>{label}</span>
                <span className={styles.serviceState}>{isUp ? "Disponible" : "Indisponible"}</span>
            </span>
        </li>
    );
}

/** State of the API and of its databases, as answered by `GET /health`. */
export function ApiStatus() {
    const { status, report, error, checkedAt, refresh } = useHealth();

    return (
        <section className={styles.panel} aria-labelledby="api-status-title">
            <div className={styles.header}>
                <h2 id="api-status-title" className={styles.title}>
                    État du service
                </h2>
                <button type="button" className="button button-secondary" onClick={refresh}>
                    Actualiser
                </button>
            </div>

            <div role="status" className={styles.body}>
                {status === "loading" && <p className={styles.message}>Vérification en cours…</p>}

                {status === "error" && (
                    <>
                        <ul className={styles.services}>
                            <ServiceState label="API" isUp={false} />
                        </ul>
                        <p className={styles.message}>{describeError(error)}</p>
                    </>
                )}

                {status === "success" && (
                    <>
                        <ul className={styles.services}>
                            <ServiceState label="API" isUp />
                            {report.services?.map(({ name, isUp }) => (
                                <ServiceState key={name} label={SERVICE_LABELS[name] ?? name} isUp={isUp} />
                            ))}
                        </ul>
                        {report.services === null && (
                            <p className={styles.message}>L'API ne détaille pas l'état des bases de données.</p>
                        )}
                    </>
                )}

                {checkedAt && (
                    <p className={styles.checkedAt}>Dernière vérification à {timeFormat.format(checkedAt)}.</p>
                )}
            </div>
        </section>
    );
}
