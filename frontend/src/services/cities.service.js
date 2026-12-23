import { ApiError } from "./apiClient.js";

/**
 * Coordinates of a city, asked for by `POST /trips`. Source: API Géo (geo.api.gouv.fr), the public list of French
 * communes chosen in docs/architecture/analyse-bdd.md. No key; only the name of the city is sent, nothing about the
 * person. This file is the only one that talks to it.
 */
const COMMUNES_URL = "https://geo.api.gouv.fr/communes";
const REQUEST_TIMEOUT_MS = 8000;

/** Same comparison as the city keys of the API: no accent, no case, any separator ("saint etienne", "Saint-Étienne"). */
const normalize = (name) =>
    name
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/œ/g, "oe")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

/**
 * Finds a French commune by its exact name; the most populated one when several share it.
 * @param {string} name As typed by the person
 * @returns {Promise<{ city: string, lat: number, lon: number }>} Official name and centre, WGS 84
 * @throws {ApiError} CITY_NOT_FOUND, or CITY_LOOKUP_FAILED when the service cannot be reached
 */
export async function findCity(name) {
    const query = new URLSearchParams({ nom: name, fields: "nom,centre,population", boost: "population", limit: "20" });
    let communes;
    try {
        const response = await fetch(`${COMMUNES_URL}?${query}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        communes = response.ok ? await response.json() : null;
    } catch {
        communes = null;
    }
    if (!Array.isArray(communes)) throw new ApiError("CITY_LOOKUP_FAILED", "The list of communes could not be read");

    const [found] = communes
        .filter(({ nom, centre }) => normalize(nom) === normalize(name) && centre?.coordinates?.length === 2)
        .sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
    if (!found) throw new ApiError("CITY_NOT_FOUND", `No French commune is named ${JSON.stringify(name)}`);

    const [lon, lat] = found.centre.coordinates;
    return { city: found.nom, lat, lon };
}
