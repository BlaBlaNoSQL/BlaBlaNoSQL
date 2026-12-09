import { isPast } from "./format.js";

/**
 * Where a trip stands, from its `status` (docs/api/api-rest.md: "planned", "in_progress", "done", "cancelled", list
 * still to be confirmed) and, for a status that has not changed yet, from its departure time.
 */

/** @param {import("./services/trips.service.js").Trip} trip @returns {boolean} The trip is on the road */
export const isUnderway = (trip) => trip.status === "in_progress";

/** @param {import("./services/trips.service.js").Trip} trip @returns {boolean} The trip has arrived, or its time has passed */
export const isOver = (trip) => trip.status === "done" || (!isUnderway(trip) && isPast(trip.departureTime));

/**
 * Only the status says it: a trip still "planned" after its departure time may never have left.
 * @param {import("./services/trips.service.js").Trip} trip
 * @returns {boolean} The trip has arrived: its participants can rate each other and replay its road
 */
export const hasTakenPlace = (trip) => trip.status === "done";

/**
 * Status of a trip in words, with the tone of its badge. The words carry the meaning: the colour only repeats it.
 * @param {import("./services/trips.service.js").Trip} trip
 * @returns {{ label: string, tone: "primary" | "warning" | "neutral" }}
 */
export function describeTripStatus(trip) {
    if (trip.status === "cancelled") return { label: "Annulé", tone: "neutral" };
    if (isUnderway(trip)) return { label: "En route", tone: "primary" };
    if (isOver(trip)) return { label: "Terminé", tone: "neutral" };
    return { label: "Pas encore parti", tone: "neutral" };
}
