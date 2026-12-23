/** Wording of the errors of the trip screens, chosen from the code and the HTTP status of an ApiError. */

const NETWORK_MESSAGES = {
    API_URL_MISSING: "Service momentanément indisponible.",
    NETWORK_ERROR: "Le service ne répond pas. Vérifiez votre connexion, puis réessayez.",
    TIMEOUT: "Le service met trop de temps à répondre. Réessayez dans un instant.",
};

/** Error codes of the trip, booking and review routes (docs/api/api-rest.md) and of services/cities.service.js. */
const CODE_MESSAGES = {
    CITY_NOT_FOUND:
        "Ville introuvable en France. Vérifiez l'orthographe des deux villes, par exemple « Saint-Étienne ».",
    CITY_LOOKUP_FAILED: "Les villes n'ont pas pu être vérifiées. Réessayez dans un instant.",
    ALREADY_REVIEWED: "Vous avez déjà évalué cette personne pour ce trajet.",
    USER_NOT_FOUND: "Ce compte n'existe plus.",
    OWN_TRIP: "Vous ne pouvez pas réserver votre propre trajet.",
    TRIP_NOT_FOUND: "Ce trajet n'existe pas ou a été supprimé.",
    BOOKING_NOT_FOUND: "Cette réservation n'existe plus. Rechargez la page.",
    ALREADY_BOOKED: "Vous avez déjà réservé ce trajet : retrouvez-le dans « Mes trajets ».",
    NO_SEATS_LEFT: "Il n'y a plus assez de places sur ce trajet. Choisissez moins de places ou un autre trajet.",
};

/** For the other codes, what the HTTP status says for sure. */
const STATUS_MESSAGES = {
    401: "Votre session a expiré. Reconnectez-vous, puis réessayez.",
    403: "Votre compte ne permet pas cette action.",
    503: "Le service est momentanément indisponible. Réessayez dans un instant.",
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
    return NETWORK_MESSAGES[error?.code] ?? CODE_MESSAGES[error?.code] ?? STATUS_MESSAGES[error?.status] ?? fallback;
}
