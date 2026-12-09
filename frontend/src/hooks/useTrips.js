import * as tripsService from "../services/trips.service.js";
import { useApiData } from "./useApiData.js";
import { useAuth } from "./useAuth.js";

/**
 * Trips matching the search criteria.
 * @param {import("../services/trips.service.js").SearchParams} params
 */
export function useTripSearch(params) {
    return useApiData((signal) => tripsService.searchTrips(params, { signal }), JSON.stringify(params));
}

/** @param {string} tripId */
export function useTrip(tripId) {
    return useApiData((signal) => tripsService.getTrip(tripId, { signal }), tripId);
}

/** Bookings of the person logged in. */
export function useMyBookings() {
    const { getToken } = useAuth();
    return useApiData((signal) => tripsService.getMyBookings(getToken(), { signal }), "my-bookings");
}

/** Trips published by the driver logged in. */
export function useMyTrips() {
    const { getToken } = useAuth();
    return useApiData((signal) => tripsService.getMyTrips(getToken(), { signal }), "my-trips");
}

/**
 * Passengers of a trip, for the driver who published it.
 * @param {string} tripId
 */
export function useTripPassengers(tripId) {
    const { getToken } = useAuth();
    return useApiData((signal) => tripsService.getTripPassengers(getToken(), tripId, { signal }), tripId);
}
