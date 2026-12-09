import { Suspense, lazy, useState } from "react";
import { Link, useParams } from "react-router";
import { DataState } from "../components/DataState.jsx";
import { FormAlert } from "../components/FormAlert.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { StatusBadge } from "../components/StatusBadge.jsx";
import { formatCoordinates, formatLongDay, formatPercent, formatTime } from "../format.js";
import { useNow } from "../hooks/useNow.js";
import { useTripTracking } from "../hooks/useTripTracking.js";
import { tripPath } from "../routes.js";
import { describeTripStatus, isOver, isUnderway } from "../tripStatus.js";
import { describeTripError } from "./tripErrors.js";
import styles from "./TrackingPage.module.css";

// The map and its library (Leaflet) are loaded with this screen only, not with the rest of the application
const TripMap = lazy(() => import("../components/TripMap.jsx").then((module) => ({ default: module.TripMap })));

/** Points of the history listed under the replay, evenly spread from the departure to the last one. */
const HISTORY_LINES = 5;

/**
 * @param {unknown} error
 * @param {string} fallback
 * @returns {string}
 */
function describeTrackingError(error, fallback) {
    if (/** @type {{ status?: number }} */ (error)?.status === 403) {
        return "Seuls le conducteur et les passagers de ce trajet peuvent le suivre.";
    }
    return describeTripError(error, fallback);
}

/** Live tracking of a trip, and replay of its road once it has arrived (mock-up 04). Participants only. */
export function TrackingPage() {
    const { tripId } = useParams();
    // A new trip starts from scratch: its positions and its stream are its own
    return <TripTracking key={tripId} tripId={tripId} />;
}

/** @param {{ tripId: string }} props */
function TripTracking({ tripId }) {
    const tracking = useTripTracking(tripId);
    const { status, error, refresh, trip } = tracking;

    return (
        <div className={`container ${styles.page}`}>
            <Link to={tripPath(tripId)} className={styles.back}>
                <span aria-hidden="true">←</span> Fiche du trajet
            </Link>
            {trip ? (
                <PageTitle title={`Suivi · ${trip.originCity} → ${trip.destinationCity}`} className={styles.title}>
                    Suivi du trajet
                    <span className="visually-hidden">
                        {" "}
                        {trip.originCity} vers {trip.destinationCity}
                    </span>
                </PageTitle>
            ) : (
                <PageTitle title="Suivi du trajet" className={styles.title} />
            )}
            <DataState
                status={status}
                loadingLabel="Chargement du suivi…"
                errorMessage={error && describeTrackingError(error, "Le suivi n'a pas pu être chargé. Réessayez.")}
                onRetry={refresh}
                placeholders={2}
            >
                {trip && <TrackingView tracking={tracking} />}
            </DataState>
        </div>
    );
}

/** @param {{ tracking: ReturnType<typeof useTripTracking> }} props */
function TrackingView({ tracking }) {
    const { trip, positions, progress, connection, liveError } = tracking;
    // null: the replay follows the last position; a number: the position chosen with the slider
    const [replayIndex, setReplayIndex] = useState(null);
    const lastIndex = positions.length - 1;
    const shownIndex = replayIndex === null ? lastIndex : Math.min(replayIndex, lastIndex);
    const shown = positions[shownIndex] ?? null;
    const current = positions.at(-1) ?? null;
    const route = `${trip.originCity} → ${trip.destinationCity}`;
    const tripStatus = describeTripStatus(trip);
    const isReplaying = replayIndex !== null && replayIndex < lastIndex;

    const mapLabel = shown
        ? `Carte du trajet ${route} : ${isReplaying ? "position rejouée" : "dernière position"} à ${formatTime(shown.ts)}.`
        : `Carte du trajet ${route} : aucune position pour l'instant.`;

    return (
        <div className={styles.layout}>
            <div className={styles.mapColumn}>
                <Suspense fallback={<div className={styles.mapLoading}>Chargement de la carte…</div>}>
                    <TripMap
                        label={mapLabel}
                        origin={{ city: trip.originCity, point: trip.origin }}
                        destination={{ city: trip.destinationCity, point: trip.destination }}
                        travelled={positions.slice(0, shownIndex + 1)}
                        marker={shown}
                    />
                </Suspense>
                <LiveIndicator connection={connection} lastPosition={current} trip={trip} />
            </div>

            <div className={styles.side}>
                <section className={styles.card} aria-labelledby="tracking-summary">
                    <div className={styles.summaryHead}>
                        <h2 id="tracking-summary" className={styles.route}>
                            {route}
                        </h2>
                        <StatusBadge tone={tripStatus.tone}>{tripStatus.label}</StatusBadge>
                    </div>
                    <p className={styles.muted}>
                        Départ {formatLongDay(trip.departureTime).toLowerCase()} à {formatTime(trip.departureTime)}
                    </p>

                    <Progress value={progress} hasPositions={positions.length > 0} />
                    <FormAlert
                        message={liveError && describeTrackingError(liveError, "Le suivi en direct s'est arrêté.")}
                    />

                    {current ? (
                        <dl className={styles.facts}>
                            <div className={styles.fact}>
                                <dt>Coordonnées</dt>
                                <dd>{formatCoordinates(current)}</dd>
                            </div>
                            <div className={styles.fact}>
                                <dt>Vitesse</dt>
                                <dd>{current.speed === null ? "Inconnue" : `${Math.round(current.speed)} km/h`}</dd>
                            </div>
                        </dl>
                    ) : (
                        <p className={styles.muted}>
                            Aucune position pour l'instant : le suivi commence quand le conducteur part.
                        </p>
                    )}
                </section>

                {positions.length > 0 && (
                    <History
                        positions={positions}
                        shownIndex={shownIndex}
                        isReplaying={isReplaying}
                        originCity={trip.originCity}
                        onReplay={(index) => setReplayIndex(index >= lastIndex ? null : index)}
                    />
                )}
            </div>
        </div>
    );
}

/**
 * "En direct · mise à jour il y a 5 s". Only the state of the connection is read out when it changes: the seconds are
 * not, so that a screen reader is not interrupted every second.
 * @param {object} props
 * @param {string} props.connection
 * @param {import("../services/positions.service.js").Position | null} props.lastPosition
 * @param {import("../services/trips.service.js").Trip} props.trip
 */
function LiveIndicator({ connection, lastPosition, trip }) {
    const now = useNow(1000);
    const secondsAgo = lastPosition ? Math.max(0, Math.round((now - Date.parse(lastPosition.ts)) / 1000)) : null;
    const states = {
        connecting: "Connexion au suivi en direct…",
        live: "En direct",
        reconnecting: "Connexion perdue, nouvelle tentative dans quelques secondes…",
        failed: "Suivi en direct arrêté",
        // No stream opened: say why, from where the trip is
        closed: isUnderway(trip)
            ? "Suivi en direct arrêté"
            : isOver(trip)
              ? "Trajet terminé"
              : "Le suivi en direct commencera au départ",
    };
    const isLive = connection === "live";

    return (
        <p className={styles.live}>
            <span className={isLive ? `${styles.dot} ${styles.dotLive}` : styles.dot} aria-hidden="true" />
            <span role="status">{states[connection]}</span>
            {isLive && secondsAgo !== null && secondsAgo < 3600 && (
                <span>
                    {" "}
                    · mise à jour il y a {secondsAgo < 60 ? `${secondsAgo} s` : `${Math.floor(secondsAgo / 60)} min`}
                </span>
            )}
        </p>
    );
}

/**
 * Share of the road done, written and drawn. Screen readers hear it every 10 %, not at each position.
 * @param {{ value: number, hasPositions: boolean }} props
 */
function Progress({ value, hasPositions }) {
    const tenth = Math.floor(value * 10) / 10;
    return (
        <div className={styles.progress}>
            <div className={styles.progressHead}>
                <span id="progress-label">Progression</span>
                <span className={styles.progressValue}>{hasPositions ? formatPercent(value) : "—"}</span>
            </div>
            <div
                className={styles.bar}
                role="progressbar"
                aria-labelledby="progress-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(value * 100)}
            >
                <span className={styles.barFill} style={{ width: `${value * 100}%` }} />
            </div>
            <p role="status" className="visually-hidden">
                {hasPositions ? `Progression : ${formatPercent(tenth)}` : ""}
            </p>
        </div>
    );
}

/**
 * Replay of the road: a slider over the positions recorded, and a few of them written out.
 * @param {object} props
 * @param {import("../services/positions.service.js").Position[]} props.positions Oldest first
 * @param {number} props.shownIndex
 * @param {boolean} props.isReplaying
 * @param {string} props.originCity
 * @param {(index: number) => void} props.onReplay
 */
function History({ positions, shownIndex, isReplaying, originCity, onReplay }) {
    const lastIndex = positions.length - 1;
    const shown = positions[shownIndex];
    const lines = [
        ...new Set(
            Array.from({ length: HISTORY_LINES }, (_, line) => Math.round((line * lastIndex) / (HISTORY_LINES - 1))),
        ),
    ];

    return (
        <section className={styles.card} aria-labelledby="history-title">
            <h2 id="history-title" className={styles.cardTitle}>
                Historique des positions
            </h2>
            <div className={styles.replay}>
                <label htmlFor="replay" className={styles.muted}>
                    Rejouer le parcours
                </label>
                <input
                    id="replay"
                    type="range"
                    min={0}
                    max={lastIndex}
                    value={shownIndex}
                    onChange={(event) => onReplay(Number(event.target.value))}
                    aria-valuetext={`${formatTime(shown.ts)}, ${formatCoordinates(shown)}`}
                    className={styles.range}
                />
                <p className={styles.replayNow}>
                    {isReplaying ? `Position de ${formatTime(shown.ts)}` : "Dernière position"}
                    {isReplaying && (
                        <button type="button" className={styles.textButton} onClick={() => onReplay(lastIndex)}>
                            Revenir à la dernière position
                        </button>
                    )}
                </p>
            </div>
            <ol className={styles.points}>
                {lines.map((index) => (
                    <li key={positions[index].ts} className={index === shownIndex ? styles.pointShown : styles.point}>
                        <time dateTime={positions[index].ts} className={styles.pointTime}>
                            {formatTime(positions[index].ts)}
                        </time>
                        <span>{index === 0 ? `Départ – ${originCity}` : formatCoordinates(positions[index])}</span>
                    </li>
                ))}
            </ol>
        </section>
    );
}
