import { useId, useState } from "react";
import { useSearchParams } from "react-router";
import { DataState, EmptyState } from "../components/DataState.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { SearchForm } from "../components/SearchForm.jsx";
import { TripCard } from "../components/TripCard.jsx";
import { formatLongDay, plural } from "../format.js";
import { useTripSearch } from "../hooks/useTrips.js";
import { readSearchQuery, SORTS, toSearchQuery } from "../searchQuery.js";
import { describeTripError } from "./tripErrors.js";
import styles from "./SearchPage.module.css";

/** Choices of the maximum price filter, in euros. */
const PRICE_CHOICES = [10, 15, 20, 25, 30, 40, 50];

/** Search results screen (mock-up 02). The criteria live in the address: see searchQuery.js. */
export function SearchPage() {
    const [query, setQuery] = useSearchParams();
    const params = readSearchQuery(query);

    if (!params) {
        return (
            <div className={`container ${styles.page}`}>
                <PageTitle title="Rechercher un trajet" className={styles.title} />
                <p className={styles.lead}>Indiquez une ville de départ, une ville d'arrivée et une date.</p>
                <SearchForm />
            </div>
        );
    }

    const updateFilters = (changes) =>
        setQuery(toSearchQuery({ ...params, ...changes }), { replace: true, state: { keepFocus: true } });

    return (
        <SearchResults key={`${params.from}|${params.to}|${params.date}`} params={params} onFilter={updateFilters} />
    );
}

/**
 * @param {object} props
 * @param {import("../services/trips.service.js").SearchParams} props.params
 * @param {(changes: Partial<import("../services/trips.service.js").SearchParams>) => void} props.onFilter
 */
function SearchResults({ params, onFilter }) {
    const { status, data: trips, error, refresh } = useTripSearch(params);
    const [isEditing, setIsEditing] = useState(false);
    const formId = useId();
    const sortLabel = SORTS.find(({ value }) => value === params.sort)?.label ?? SORTS[0].label;
    const dayLabel = formatLongDay(`${params.date}T12:00:00`);
    const countLabel = trips?.length === 1 ? "1 trajet trouvé" : `${trips?.length ?? 0} trajets trouvés`;

    return (
        <>
            <div className={styles.band}>
                <div className={`container ${styles.bandInner}`}>
                    <div className={styles.summary}>
                        <PageTitle title={`${params.from} → ${params.to}`} className={styles.title}>
                            {params.from} <span aria-hidden="true">→</span>
                            <span className="visually-hidden">vers</span> {params.to}
                        </PageTitle>
                        <p className={styles.criteria}>
                            {dayLabel} · {plural(params.seatsMin, "passager")}
                        </p>
                    </div>
                    <button
                        type="button"
                        className="button button-secondary"
                        aria-expanded={isEditing}
                        aria-controls={formId}
                        onClick={() => setIsEditing((value) => !value)}
                    >
                        {isEditing ? "Fermer" : "Modifier la recherche"}
                    </button>
                    {isEditing && (
                        <div id={formId} className={styles.editForm}>
                            <SearchForm initial={params} />
                        </div>
                    )}
                </div>
            </div>

            <div className={`container ${styles.layout}`}>
                <form className={styles.filters} aria-label="Trier et filtrer" onSubmit={(e) => e.preventDefault()}>
                    <fieldset className={styles.fieldset}>
                        <legend className={styles.legend}>Trier par</legend>
                        {SORTS.map(({ value, label }) => (
                            <label key={value} className={styles.choice}>
                                <input
                                    type="radio"
                                    name="sort"
                                    value={value}
                                    checked={params.sort === value}
                                    onChange={() => onFilter({ sort: value })}
                                />
                                {label}
                            </label>
                        ))}
                    </fieldset>

                    <div className={styles.fieldset}>
                        <label htmlFor={`${formId}-price`} className={styles.legend}>
                            Prix maximum par place
                        </label>
                        <select
                            id={`${formId}-price`}
                            className={styles.select}
                            value={params.priceMax ?? ""}
                            onChange={(event) =>
                                onFilter({ priceMax: event.target.value ? Number(event.target.value) : undefined })
                            }
                        >
                            <option value="">Peu importe</option>
                            {PRICE_CHOICES.map((price) => (
                                <option key={price} value={price}>
                                    {price} € au plus
                                </option>
                            ))}
                        </select>
                    </div>

                    <button
                        type="button"
                        className={styles.reset}
                        onClick={() => onFilter({ sort: "departure", priceMax: undefined })}
                    >
                        Réinitialiser les filtres
                    </button>
                </form>

                <section className={styles.results} aria-label="Résultats de la recherche">
                    {/* Always present, only its text changes: a region created with its text is often not read */}
                    <p role="status" className="visually-hidden">
                        {status === "success" ? countLabel : ""}
                    </p>
                    <DataState
                        status={status}
                        loadingLabel="Recherche des trajets…"
                        errorMessage={error && describeTripError(error, "La recherche n'a pas abouti. Réessayez.")}
                        onRetry={refresh}
                    >
                        <div className={styles.resultsHead}>
                            <h2 className={styles.count}>{countLabel}</h2>
                            <p className={styles.sorted}>Triés par {sortLabel.toLowerCase()}</p>
                        </div>
                        {trips?.length === 0 ? (
                            <EmptyState title="Aucun trajet ne correspond à votre recherche">
                                <p>
                                    Essayez une autre date, retirez le filtre de prix ou vérifiez l'orthographe des
                                    villes.
                                </p>
                            </EmptyState>
                        ) : (
                            <ul className={styles.list}>
                                {trips?.map((trip) => (
                                    <li key={trip.id}>
                                        <TripCard trip={trip} />
                                    </li>
                                ))}
                            </ul>
                        )}
                    </DataState>
                </section>
            </div>
        </>
    );
}
