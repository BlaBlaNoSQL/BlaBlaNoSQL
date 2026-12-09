const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True for a well-formed uuid string (any version, any case), the only form an id of the database can take.
 * Shared by the models that receive an id and, later, by the middleware that validates ids from the URL.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isUuid(value) {
    return typeof value === "string" && UUID_PATTERN.test(value);
}
