import { useState } from "react";
import { useNavigate } from "react-router";
import { toDateInputValue } from "../format.js";
import { focusFirstError, onlyErrors, readField } from "../pages/authForm.js";
import { ROUTES } from "../routes.js";
import { MAX_SEATS, toSearchQuery } from "../searchQuery.js";
import { SelectField } from "./SelectField.jsx";
import { TextField } from "./TextField.jsx";
import styles from "./SearchForm.module.css";

const SEAT_OPTIONS = Array.from({ length: MAX_SEATS }, (_, index) => ({
    value: String(index + 1),
    label: index === 0 ? "1 passager" : `${index + 1} passagers`,
}));

/**
 * Search bar of mock-up 01: departure, arrival, date, passengers. It opens the results screen with the criteria
 * in its address. Other criteria of the current search (sort, maximum price) are kept.
 * @param {object} props
 * @param {Partial<import("../services/trips.service.js").SearchParams>} [props.initial] Current search, if any
 * @param {string} [props.headingId] Id of the heading that names the form, for screen readers
 */
export function SearchForm({ initial = {}, headingId }) {
    const navigate = useNavigate();
    const [errors, setErrors] = useState({});
    const today = toDateInputValue();

    const handleSubmit = (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const formData = new FormData(form);
        const values = {
            from: readField(formData, "from").trim(),
            to: readField(formData, "to").trim(),
            date: readField(formData, "date"),
            seatsMin: readField(formData, "seatsMin"),
        };
        const found = onlyErrors({
            from: values.from ? null : "Saisissez la ville de départ.",
            to: values.to ? null : "Saisissez la ville d'arrivée.",
            date: !values.date
                ? "Choisissez la date du départ."
                : values.date < today
                  ? "Choisissez aujourd'hui ou une date à venir."
                  : null,
        });
        setErrors(found);
        if (Object.keys(found).length > 0) {
            focusFirstError(form, Object.keys(found));
            return;
        }
        navigate(`${ROUTES.search}?${toSearchQuery({ ...initial, ...values })}`);
    };

    return (
        <form noValidate onSubmit={handleSubmit} className={styles.form} aria-labelledby={headingId}>
            <TextField
                label="Départ"
                name="from"
                autoComplete="off"
                placeholder="Ex. : Limoges"
                defaultValue={initial.from}
                error={errors.from}
            />
            <TextField
                label="Arrivée"
                name="to"
                autoComplete="off"
                placeholder="Ex. : Bordeaux"
                defaultValue={initial.to}
                error={errors.to}
            />
            <TextField
                label="Date"
                name="date"
                type="date"
                min={today}
                defaultValue={initial.date ?? today}
                error={errors.date}
            />
            <SelectField
                label="Passagers"
                name="seatsMin"
                options={SEAT_OPTIONS}
                defaultValue={String(initial.seatsMin ?? 1)}
            />
            <button type="submit" className={`button button-primary ${styles.submit}`}>
                <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
                    <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
                    <path d="M12 12l4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
                Rechercher
            </button>
        </form>
    );
}
