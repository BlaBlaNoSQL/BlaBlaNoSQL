import { useState } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { AuthPanel } from "../components/AuthPanel.jsx";
import { FormAlert } from "../components/FormAlert.jsx";
import { RoleChoice } from "../components/RoleChoice.jsx";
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
    validateRequired,
} from "./authForm.js";
import styles from "./AuthForm.module.css";

/** Sign-up screen (mock-up 07b). The account is created, then the person is logged in. */
export function RegisterPage() {
    const { user, register } = useAuth();
    const location = useLocation();
    const { status, error, submit } = useFormSubmit(register);
    const [errors, setErrors] = useState({});

    if (user) {
        return <Navigate to={getRedirectPath(location.state, ROUTES.home)} replace />;
    }

    const handleSubmit = (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const formData = new FormData(form);
        const values = {
            firstName: readField(formData, "firstName").trim(),
            lastName: readField(formData, "lastName").trim(),
            email: readField(formData, "email").trim(),
            password: readField(formData, "password"),
            // Only the two roles of the sign-up form are ever sent: never "admin"
            role: readField(formData, "role") === "conducteur" ? "conducteur" : "passager",
        };
        const found = onlyErrors({
            firstName: validateRequired(values.firstName, "Saisissez votre prénom."),
            lastName: validateRequired(values.lastName, "Saisissez votre nom."),
            email: validateEmail(values.email),
            password: validatePassword(values.password),
        });
        setErrors(found);
        if (Object.keys(found).length > 0) {
            focusFirstError(form, Object.keys(found));
            return;
        }
        submit(values);
    };

    // The account exists: the form is replaced, so that nobody sends it again into a conflict
    if (status === "error" && error.code === "REGISTERED_LOGIN_FAILED") {
        return (
            <AuthPanel
                title="Inscription"
                heading="Compte créé"
                brandTitle="Rejoignez la route."
                brandLead="Créez votre compte pour publier vos trajets, réserver une place et suivre chaque départ en direct."
            >
                <FormAlert message="Votre compte a bien été créé, mais la connexion a échoué. Connectez-vous avec le même e-mail et le même mot de passe.">
                    <br />
                    <Link to={ROUTES.login}>Aller à la connexion</Link>
                </FormAlert>
            </AuthPanel>
        );
    }

    return (
        <AuthPanel
            title="Inscription"
            heading="Créer un compte"
            brandTitle="Rejoignez la route."
            brandLead="Créez votre compte pour publier vos trajets, réserver une place et suivre chaque départ en direct."
        >
            <form noValidate onSubmit={handleSubmit} className={styles.form}>
                <div className={styles.nameRow}>
                    <TextField label="Prénom" name="firstName" autoComplete="given-name" error={errors.firstName} />
                    <TextField label="Nom" name="lastName" autoComplete="family-name" error={errors.lastName} />
                </div>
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
                    autoComplete="new-password"
                    error={errors.password}
                />
                <RoleChoice name="role" />
                <FormAlert message={status === "error" ? describeAuthError(error, "register") : null} />
                <button type="submit" disabled={status === "loading"} className="button button-primary">
                    {status === "loading" ? "Création en cours…" : "Créer mon compte"}
                </button>
            </form>
        </AuthPanel>
    );
}
