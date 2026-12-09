/** Wording of the errors of the trip screens, chosen from the code and the HTTP status of an ApiError. */

const NETWORK_MESSAGES = {
    API_URL_MISSING: "Service momentanément indisponible.",
    NETWORK_ERROR: "Le service ne répond pas. Vérifiez votre connexion, puis réessayez.",
    TIMEOUT: "Le service met trop de temps à répondre. Réessayez dans un instant.",
};

/**
 * @param {{ code?: string, status?: number | null }} error
 * @param {string} fallback What failed, said to the person, e.g. "Les trajets n'ont pas pu être chargés."
 * @returns {string}
 */
export function describeTripError(error, fallback) {
    if (error?.code === "API_URL_MISSING") {
        console.error("VITE_API_URL is not set: fill it in the .env file, then restart the site");
    }
    if (NETWORK_MESSAGES[error?.code]) return NETWORK_MESSAGES[error.code];
    switch (error?.status) {
        case 401:
            return "Votre session a expiré. Reconnectez-vous, puis réessayez.";
        case 403:
            return error.code === "OWN_TRIP"
                ? "Vous ne pouvez pas réserver votre propre trajet."
                : "Votre compte ne permet pas cette action.";
        case 404:
            return "Ce trajet n'existe pas ou a été supprimé.";
        case 409:
            return error.code === "ALREADY_BOOKED"
                ? "Vous avez déjà réservé ce trajet : retrouvez-le dans « Mes trajets »."
                : "Il n'y a plus assez de places sur ce trajet. Choisissez moins de places ou un autre trajet.";
        case 503:
            return "Le service est momentanément indisponible. Réessayez dans un instant.";
        default:
            return fallback;
    }
}
