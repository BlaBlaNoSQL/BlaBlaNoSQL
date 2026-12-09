import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { FormAlert } from "../components/FormAlert.jsx";
import { PageTitle } from "../components/PageTitle.jsx";
import { SelectField } from "../components/SelectField.jsx";
import { TextField } from "../components/TextField.jsx";
import { toDateInputValue } from "../format.js";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { ROUTES, tripPath } from "../routes.js";
import { MAX_SEATS } from "../searchQuery.js";
import * as tripsService from "../services/trips.service.js";
import { focusFirstError, onlyErrors, readField } from "./authForm.js";
import { describeTripError } from "./tripErrors.js";
import styles from "./PublishPage.module.css";

const SEAT_OPTIONS = Array.from({ length: MAX_SEATS }, (_, index) => ({
    value: String(index + 1),
    label: String(index + 1),
}));

const CITY_MAX_LENGTH = 100;
const PRICE_MAX = 500;

/**
 * Checks the form. Returns the errors by field, and the trip to send when there is none.
 * @param {FormData} formData
 */
function validate(formData) {
    const originCity = readField(formData, "originCity").trim();
    const destinationCity = readField(formData, "destinationCity").trim();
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

    return {
        errors,
        trip: {
            originCity,
            destinationCity,
            departureTime: Number.isNaN(departure.getTime()) ? "" : departure.toISOString(),
            price: Math.round(price * 100) / 100,
            seatsTotal: Number(readField(formData, "seatsTotal")),
            pets: formData.get("pets") === "on",
            smoking: formData.get("smoking") === "on",
        },
    };
}

/** Screen to publish a trip (mock-up 05). Shown to drivers only; the API checks the role for real. */
export function PublishPage() {
    const { user, getToken } = useAuth();
    const navigate = useNavigate();
    const [errors, setErrors] = useState({});
    const { status, error, submit } = useFormSubmit(async (trip) => {
        const published = await tripsService.publishTrip(getToken(), trip);
        navigate(tripPath(published.id), { replace: true });
    });

    if (user?.role !== "conducteur") {
        return (
            <div className={`container ${styles.page}`}>
                <PageTitle title="Publier un trajet" className={styles.title} />
                <p className={styles.lead}>
                    Seuls les comptes conducteur peuvent publier un trajet. Votre compte est un compte passager : vous
                    pouvez rechercher et réserver des trajets.
                </p>
                <Link to={ROUTES.search} className="button button-primary">
                    Rechercher un trajet
                </Link>
            </div>
        );
    }

    const handleSubmit = (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const { errors: found, trip } = validate(new FormData(form));
        setErrors(found);
        if (Object.keys(found).length > 0) {
            focusFirstError(form, Object.keys(found));
            return;
        }
        submit(trip);
    };

    return (
        <div className={`container ${styles.page}`}>
            <div>
                <PageTitle title="Publier un trajet" className={styles.title} />
                <p className={styles.lead}>Votre trajet sera visible dans les recherches dès sa publication.</p>
            </div>

            <form noValidate onSubmit={handleSubmit} className={styles.form}>
                <p className={styles.required}>Tous les champs sont obligatoires, sauf mention contraire.</p>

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

                <fieldset className={styles.section}>
                    <legend className={styles.sectionTitle}>Date et places</legend>
                    <div className={`${styles.grid} ${styles.gridFour}`}>
                        <TextField label="Date" name="date" type="date" min={toDateInputValue()} error={errors.date} />
                        <TextField label="Heure de départ" name="time" type="time" error={errors.time} />
                        <SelectField
                            label="Places proposées"
                            name="seatsTotal"
                            options={SEAT_OPTIONS}
                            defaultValue="3"
                        />
                        <TextField
                            label="Prix par place (€)"
                            name="price"
                            inputMode="decimal"
                            placeholder="Ex. : 18"
                            error={errors.price}
                        />
                    </div>
                </fieldset>

                <fieldset className={styles.section}>
                    <legend className={styles.sectionTitle}>Préférences (facultatif)</legend>
                    <label className={styles.check}>
                        <input type="checkbox" name="pets" />
                        Animaux acceptés
                    </label>
                    <label className={styles.check}>
                        <input type="checkbox" name="smoking" />
                        Fumeur autorisé
                    </label>
                </fieldset>

                <FormAlert
                    message={
                        status === "error"
                            ? describeTripError(error, "Le trajet n'a pas pu être publié. Réessayez.")
                            : null
                    }
                />

                <div className={styles.actions}>
                    <Link to={ROUTES.myTrips} className="button button-secondary">
                        Annuler
                    </Link>
                    <button type="submit" disabled={status === "loading"} className="button button-primary">
                        {status === "loading" ? "Publication en cours…" : "Publier le trajet"}
                    </button>
                </div>
            </form>
        </div>
    );
}
