/** Paths of the screens. They are in French: users read them in the address bar. */
export const ROUTES = {
    home: "/",
    login: "/connexion",
    register: "/inscription",
    profile: "/profil",
    search: "/recherche",
    trip: "/trajets/:tripId",
    publish: "/publier",
    myTrips: "/mes-trajets",
};

/** @param {string} tripId @returns {string} Path of the page of a trip */
export const tripPath = (tripId) => `/trajets/${encodeURIComponent(tripId)}`;
