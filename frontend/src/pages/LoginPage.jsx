import { useState } from "react";
import { Navigate, useLocation } from "react-router";
import { FormAlert } from "../components/FormAlert.jsx";
import { AuthPanel } from "../components/AuthPanel.jsx";
import { TextField } from "../components/TextField.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { useFormSubmit } from "../hooks/useFormSubmit.js";
import { ROUTES } from "../routes.js";
import {
    describeAuthError,
    focusFirstError,
    getRedirectPath,
    onlyErrors,
    readField,
    validateEmail,
    validatePassword,
} from "./authForm.js";
import styles from "./AuthForm.module.css";

/** Login screen (mock-up 07). Once logged in, it leads to the page that was asked for, or to the home page. */
export function LoginPage() {
    const { user, hasExpired, login } = useAuth();
    const location = useLocation();
    const { status, error, submit } = useFormSubmit(login);
    const [errors, setErrors] = useState({});

    if (user) {
        return <Navigate to={getRedirectPath(location.state, ROUTES.home)} replace />;
    }

    const handleSubmit = (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const formData = new FormData(form);
        const values = { email: readField(formData, "email").trim(), password: readField(formData, "password") };
        const found = onlyErrors({ email: validateEmail(values.email), password: validatePassword(values.password) });
        setErrors(found);
        if (Object.keys(found).length > 0) {
            focusFirstError(form, Object.keys(found));
            return;
        }
        submit(values);
    };

    return (
        <AuthPanel
            title="Connexion"
            heading="Se connecter"
            brandTitle="Content de vous revoir."
            brandLead="Retrouvez vos réservations, vos trajets publiés et le suivi en direct de vos prochains départs."
        >
            <form noValidate onSubmit={handleSubmit} className={styles.form}>
                {/* Until the next attempt gives its own answer */}
                <FormAlert
                    message={
                        hasExpired && status === "idle"
                            ? "Votre session a expiré. Reconnectez-vous pour continuer."
                            : null
                    }
                />
                <TextField
                    label="Adresse e-mail"
                    name="email"
                    type="email"
                    autoComplete="email"
                    placeholder="vous@exemple.fr"
                    error={errors.email}
                />
                <TextField
                    label="Mot de passe"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    error={errors.password}
                />
                {/* Display only, and visibly inactive: the API has no route to reset a password */}
                <span className={styles.forgot}>Mot de passe oublié ?</span>
                <FormAlert message={status === "error" ? describeAuthError(error, "login") : null} />
                <button type="submit" disabled={status === "loading"} className="button button-primary">
                    {status === "loading" ? "Connexion en cours…" : "Se connecter"}
                </button>
            </form>
        </AuthPanel>
    );
}
