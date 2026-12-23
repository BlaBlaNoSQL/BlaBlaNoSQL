import { useState } from "react";
import { Link } from "react-router";
import { FormAlert } from "../components/FormAlert.jsx";
import { SelectField } from "../components/SelectField.jsx";
import { TextField } from "../components/TextField.jsx";
import { formatTime, toDateInputValue } from "../format.js";
import { MAX_SEATS } from "../searchQuery.js";
import { focusFirstError, onlyErrors, readField } from "./authForm.js";
import styles from "./TripForm.module.css";

const CITY_MAX_LENGTH = 100;
const PRICE_MAX = 500;

/** @param {number} min @returns {{ value: string, label: string }[]} From `min` to MAX_SEATS seats */
const seatOptions = (min) =>
    Array.from({ length: MAX_SEATS - min + 1 }, (_, index) => ({
        value: String(min + index),
        label: String(min + index),
    }));

/** @param {string} iso @returns {{ date: string, time: string }} Values of the two fields, in local time */
const toDepartureFields = (iso) => ({ date: toDateInputValue(new Date(iso)), time: formatTime(iso) });

/**
 * Checks the form. Returns the errors by field, and the trip to send when there is none.
 * @param {FormData} formData
 * @param {import("../services/trips.service.js").Trip} [published] The trip being edited: its cities do not change
 */
function validate(formData, published) {
    const originCity = published?.originCity ?? readField(formData, "originCity").trim();
    const destinationCity = published?.destinationCity ?? readField(formData, "destinationCity").trim();
    const date = readField(formData, "date");
    const time = readField(formData, "time");
    const priceText = readField(formData, "price").replace(",", ".").trim();
    const price = Number(priceText);
    const departure = new Date(`${date}T${time}`);
    const today = toDateInputValue();

    const cityError = (city, label) => {
        if (!city) return `Saisissez la ville ${label}.`;
        return city.length > CITY_MAX_LENGTH ? `${CITY_MAX_LENGTH} caractères au plus.` : null;
    };
    const errors = onlyErrors({
        originCity: cityError(originCity, "de départ"),
        destinationCity:
            cityError(destinationCity, "d'arrivée") ??
            (destinationCity.toLowerCase() === originCity.toLowerCase()
                ? "La ville d'arrivée doit être différente de la ville de départ."
                : null),
        date: !date
            ? "Choisissez la date du départ."
            : date < today
              ? "Cette date est passée : choisissez aujourd'hui ou un jour à venir."
              : null,
        // Only today can have a time already past: an earlier day is reported on the date
        time: !time
            ? "Choisissez l'heure du départ."
            : date === today && departure.getTime() <= Date.now()
              ? "Cette heure est passée : choisissez une heure à venir."
              : null,
        price:
            priceText === "" || !Number.isFinite(price) || price < 1 || price > PRICE_MAX
                ? `Saisissez un prix entre 1 et ${PRICE_MAX} €, par exemple 18.`
                : null,
    });

    // Fields left as they were give back the very same departure: they have no seconds, the trip may have some
    const before = published && toDepartureFields(published.departureTime);
    const isSameDeparture = before?.date === date && before?.time === time;
    const departureTime = Number.isNaN(departure.getTime()) ? "" : departure.toISOString();

    return {
        errors,
        trip: {
            originCity,
            destinationCity,
            departureTime: isSameDeparture ? published.departureTime : departureTime,
            price: Math.round(price * 100) / 100,
            seatsTotal: Number(readField(formData, "seatsTotal")),
            pets: formData.get("pets") === "on",
            smoking: formData.get("smoking") === "on",
        },
    };
}

/**
 * Form of a trip, shared by the screens to publish it (mock-up 05) and to edit it. With `trip`, the fields are filled
 * in and the cities are plain text: another route is another trip.
 * @param {object} props
 * @param {import("../services/trips.service.js").Trip} [props.trip] The trip to edit; none to publish a new one
 * @param {string} props.submitLabel e.g. "Publier le trajet"
 * @param {string} props.busyLabel Shown while the form is sent, e.g. "Publication en cours…"
 * @param {boolean} props.isBusy
 * @param {string | null} props.errorMessage Why the API refused the form, in French
 * @param {string} props.cancelTo Path of the "Annuler" link
 * @param {(trip: Parameters<typeof import("../services/trips.service.js").publishTrip>[1]) => void} props.onSubmit
 *   Called with the whole trip once the fields are right
 */
export function TripForm({ trip, submitLabel, busyLabel, isBusy, errorMessage, cancelTo, onSubmit }) {
    const [errors, setErrors] = useState({});
    const booked = trip ? trip.seatsTotal - trip.seatsLeft : 0;
    const departure = trip && toDepartureFields(trip.departureTime);

    const handleSubmit = (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const { errors: found, trip: values } = validate(new FormData(form), trip);
        setErrors(found);
        if (Object.keys(found).length > 0) {
            focusFirstError(form, Object.keys(found));
            return;
        }
        onSubmit(values);
    };

    return (
        <form noValidate onSubmit={handleSubmit} className={styles.form}>
            <p className={styles.required}>Tous les champs sont obligatoires, sauf mention contraire.</p>

            {trip ? (
                <section className={styles.section} aria-labelledby="route-title">
                    <h2 id="route-title" className={styles.sectionTitle}>
                        Itinéraire
                    </h2>
                    <dl className={`${styles.grid} ${styles.fixed}`}>
                        <div>
                            <dt className={styles.fixedLabel}>Ville de départ</dt>
                            <dd className={styles.fixedValue}>{trip.originCity}</dd>
                        </div>
                        <div>
                            <dt className={styles.fixedLabel}>Ville d'arrivée</dt>
                            <dd className={styles.fixedValue}>{trip.destinationCity}</dd>
                        </div>
                    </dl>
                    <p className={styles.help}>
                        Pour changer de ville, supprimez ce trajet, puis publiez-en un nouveau.
                    </p>
                </section>
            ) : (
                <fieldset className={styles.section}>
                    <legend className={styles.sectionTitle}>Itinéraire</legend>
                    <div className={styles.grid}>
                        <TextField
                            label="Ville de départ"
                            name="originCity"
                            autoComplete="off"
                            maxLength={CITY_MAX_LENGTH}
                            error={errors.originCity}
                        />
                        <TextField
                            label="Ville d'arrivée"
                            name="destinationCity"
                            autoComplete="off"
                            maxLength={CITY_MAX_LENGTH}
                            error={errors.destinationCity}
                        />
                    </div>
                </fieldset>
            )}

            <fieldset className={styles.section}>
                <legend className={styles.sectionTitle}>Date et places</legend>
                {booked > 0 && (
                    <p className={styles.help}>
                        {booked > 1 ? `${booked} places sont déjà réservées` : "1 place est déjà réservée"} : vous ne
                        pouvez pas en proposer moins.
                    </p>
                )}
                <div className={`${styles.grid} ${styles.gridFour}`}>
                    <TextField
                        label="Date"
                        name="date"
                        type="date"
                        min={toDateInputValue()}
                        defaultValue={departure?.date}
                        error={errors.date}
                    />
                    <TextField
                        label="Heure de départ"
                        name="time"
                        type="time"
                        defaultValue={departure?.time}
                        error={errors.time}
                    />
                    <SelectField
                        label="Places proposées"
                        name="seatsTotal"
                        options={seatOptions(Math.max(1, booked))}
                        defaultValue={String(trip?.seatsTotal ?? 3)}
                    />
                    <TextField
                        label="Prix par place (€)"
                        name="price"
                        inputMode="decimal"
                        placeholder="Ex. : 18"
                        defaultValue={trip && String(trip.price).replace(".", ",")}
                        error={errors.price}
                    />
                </div>
            </fieldset>

            <fieldset className={styles.section}>
                <legend className={styles.sectionTitle}>Préférences (facultatif)</legend>
                <label className={styles.check}>
                    <input type="checkbox" name="pets" defaultChecked={trip?.pets} />
                    Animaux acceptés
                </label>
                <label className={styles.check}>
                    <input type="checkbox" name="smoking" defaultChecked={trip?.smoking} />
                    Fumeur autorisé
                </label>
            </fieldset>

            <FormAlert message={errorMessage} />

            <div className={styles.actions}>
                <Link to={cancelTo} className="button button-secondary">
                    Annuler
                </Link>
                <button type="submit" disabled={isBusy} className="button button-primary">
                    {isBusy ? busyLabel : submitLabel}
                </button>
            </div>
        </form>
    );
}
