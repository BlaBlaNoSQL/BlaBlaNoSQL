/** Paths of the screens. They are in French: users read them in the address bar. */
export const ROUTES = {
    home: "/",
    login: "/connexion",
    register: "/inscription",
    profile: "/profil",
    search: "/recherche",
    trip: "/trajets/:tripId",
    tracking: "/trajets/:tripId/suivi",
    publish: "/publier",
    myTrips: "/mes-trajets",
};

/** @param {string} tripId @returns {string} Path of the page of a trip */
export const tripPath = (tripId) => `/trajets/${encodeURIComponent(tripId)}`;

/** @param {string} tripId @returns {string} Path of the live tracking (and replay) of a trip */
export const trackingPath = (tripId) => `${tripPath(tripId)}/suivi`;
