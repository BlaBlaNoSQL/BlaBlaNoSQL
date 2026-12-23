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

/** @param {import("./services/trips.service.js").Trip} trip @returns {boolean} Not left yet: its driver can edit or delete it */
export const canBeChanged = (trip) => trip.status === "planned" && !isPast(trip.departureTime);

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

/**
 * What the positions say about a trip, for the tracking only.
 * @typedef {object} PositionEvidence
 * @property {boolean} hasPositions The trip has at least one position, in its history or live
 * @property {boolean} hasCurrentPosition The API gave a current position: a point less than 10 minutes old (it erases it after)
 * @property {boolean} hasLivePositions Positions arrived from the stream while the page was open
 */

/**
 * Nothing moves a trip to "in_progress" yet (PUT /trips/:id accepts a `status`, but the API never changes it by itself and
 * the site does not send it), so for the tracking a "planned" trip is read from its positions. The history has no `progress` and the API erases the current position 10 minutes after the last point: only a
 * current or a live position proves the trip is on the road now.
 * - no position at all: unchanged (not left yet, nothing to follow);
 * - a current position, or positions received live: "in_progress";
 * - only history: the trip is over, "done" (replay, no stream).
 * "in_progress", "done" and "cancelled" are the API's word and never change.
 * @param {import("./services/trips.service.js").Trip} trip
 * @param {PositionEvidence} evidence
 * @returns {import("./services/trips.service.js").Trip} The trip, with the status its positions say when it is "planned"
 */
export function withInferredStatus(trip, { hasPositions, hasCurrentPosition, hasLivePositions }) {
    if (trip.status !== "planned" || !hasPositions) return trip;
    return { ...trip, status: hasCurrentPosition || hasLivePositions ? "in_progress" : "done" };
}
