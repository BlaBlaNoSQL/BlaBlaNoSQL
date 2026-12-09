/**
 * Search criteria kept in the address of the results screen (`/recherche?from=…&to=…&date=…`), so that a search
 * can be shared, reloaded or reached with the back button. The names are those of `GET /trips/search`.
 */

/** The API caps nothing yet; the mock-up offers 1 to 8 passengers. */
export const MAX_SEATS = 8;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const SORTS = [
    { value: "departure", label: "Départ le plus tôt" },
    { value: "price", label: "Prix le plus bas" },
];

/**
 * @param {string | null} value
 * @param {number} min
 * @param {number} max
 * @returns {number | undefined} The whole number, when it is within bounds
 */
function readInt(value, min, max) {
    const number = Number(value);
    return value && Number.isInteger(number) && number >= min && number <= max ? number : undefined;
}

/**
 * Reads the criteria from the address. Anything typed by hand in the address is checked here.
 * @param {URLSearchParams} query
 * @returns {import("./services/trips.service.js").SearchParams | null} null when a required criterion is missing
 */
export function readSearchQuery(query) {
    const from = (query.get("from") ?? "").trim();
    const to = (query.get("to") ?? "").trim();
    const date = query.get("date") ?? "";
    if (!from || !to || !DATE_PATTERN.test(date) || Number.isNaN(Date.parse(date))) return null;

    const sort = SORTS.some(({ value }) => value === query.get("sort")) ? query.get("sort") : "departure";
    return {
        from,
        to,
        date,
        seatsMin: readInt(query.get("seatsMin"), 1, MAX_SEATS) ?? 1,
        priceMax: readInt(query.get("priceMax"), 1, 1000),
        sort,
    };
}

/**
 * @param {Partial<import("./services/trips.service.js").SearchParams>} params
 * @returns {string} Query string, without the "?"
 */
export function toSearchQuery(params) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== "") query.set(key, String(value));
    }
    return query.toString();
}
