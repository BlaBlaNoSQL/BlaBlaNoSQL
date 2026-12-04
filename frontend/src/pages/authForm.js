/** Helpers shared by the login and sign-up screens: validation of the fields and wording of the errors. */

/** bcrypt only reads the first 72 bytes of a password (docs/securite/jwt.md). */
const PASSWORD_MAX_BYTES = 72;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * @param {FormData} formData
 * @param {string} name
 * @returns {string} The text of the field, "" when it is absent
 */
export function readField(formData, name) {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
}

/** @param {string} value @returns {string | null} Error message, null when the value is right */
export function validateRequired(value, message) {
    return value.trim() === "" ? message : null;
}

/** @param {string} email @returns {string | null} */
export function validateEmail(email) {
    if (email.trim() === "") return "Saisissez votre adresse e-mail.";
    if (!EMAIL_PATTERN.test(email.trim())) return "Saisissez une adresse e-mail valide, par exemple vous@exemple.fr.";
    return null;
}

/** @param {string} password @returns {string | null} */
export function validatePassword(password) {
    if (password === "") return "Saisissez votre mot de passe.";
    if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
        return "Le mot de passe est trop long : 72 caractères au plus (moins si vous utilisez des accents).";
    }
    return null;
}

/**
 * Keeps the fields that have an error.
 * @param {Record<string, string | null>} results Message or null, by field name
 * @returns {Record<string, string>}
 */
export function onlyErrors(results) {
    return Object.fromEntries(Object.entries(results).filter(([, message]) => message !== null));
}

/**
 * Moves the focus to the first field in error, in the order of the form.
 * @param {HTMLFormElement} form
 * @param {string[]} names Names of the fields in error
 */
export function focusFirstError(form, names) {
    const first = Array.from(form.elements).find((element) => names.includes(element.name));
    first?.focus();
}

const NETWORK_MESSAGES = {
    API_URL_MISSING: "Service momentanément indisponible.",
    NETWORK_ERROR: "Le service ne répond pas. Vérifiez votre connexion, puis réessayez.",
    TIMEOUT: "Le service met trop de temps à répondre. Réessayez dans un instant.",
};

/**
 * Message in French for a failed login or sign-up, chosen from the code and the HTTP status of the error.
 * @param {{ code?: string, status?: number | null }} error
 * @param {"login" | "register"} action
 * @returns {string} What went wrong and what to do
 */
export function describeAuthError(error, action) {
    if (error.code === "API_URL_MISSING")
        console.error("VITE_API_URL is not set: fill it in the .env file, then restart the site");
    if (NETWORK_MESSAGES[error.code]) return NETWORK_MESSAGES[error.code];
    switch (error.status) {
        case 400:
            return "Les informations saisies ne sont pas valides. Vérifiez les champs, puis réessayez.";
        case 401:
            return "Adresse e-mail ou mot de passe incorrect.";
        case 403:
            return "Ce compte est suspendu. Contactez l'assistance.";
        case 409:
            return action === "register"
                ? "Un compte existe déjà avec cette adresse e-mail. Connectez-vous, ou utilisez une autre adresse."
                : "Une erreur est survenue. Réessayez dans un instant.";
        case 429:
            return "Trop de tentatives de connexion. Patientez quelques minutes, puis réessayez.";
        case 503:
            return "Le service est momentanément indisponible. Réessayez dans un instant.";
        default:
            return action === "register"
                ? "Votre compte n'a pas pu être créé. Réessayez dans un instant."
                : "La connexion a échoué. Réessayez dans un instant.";
    }
}

/**
 * Page to go to after a login: the one the person asked for before being sent to the login screen, if any.
 * @param {unknown} state `location.state` of the login screen
 * @param {string} fallback Path to use otherwise
 * @returns {string} A path of this application (never an external address)
 */
export function getRedirectPath(state, fallback) {
    const from = state?.from;
    const path = typeof from?.pathname === "string" ? from.pathname : "";
    if (!path.startsWith("/") || path.startsWith("//")) return fallback;
    return `${path}${from.search ?? ""}${from.hash ?? ""}`;
}
