/** Paths of the screens. They are in French: users read them in the address bar. */
export const ROUTES = {
    home: "/",
    login: "/connexion",
    register: "/inscription",
    profile: "/profil",
    search: "/recherche",
    trip: "/trajets/:tripId",
    tracking: "/trajets/:tripId/suivi",
    editTrip: "/trajets/:tripId/modifier",
    publish: "/publier",
    myTrips: "/mes-trajets",
};

/** The tab of "Mes trajets" that lists the trips published by the driver. */
export const PUBLISHED_TRIPS_PATH = `${ROUTES.myTrips}?onglet=publies`;

/** @param {string} tripId @returns {string} Path of the page of a trip */
export const tripPath = (tripId) => `/trajets/${encodeURIComponent(tripId)}`;

/** @param {string} tripId @returns {string} Path of the live tracking (and replay) of a trip */
export const trackingPath = (tripId) => `${tripPath(tripId)}/suivi`;

/** @param {string} tripId @returns {string} Path of the screen to edit a trip */
export const editTripPath = (tripId) => `${tripPath(tripId)}/modifier`;
