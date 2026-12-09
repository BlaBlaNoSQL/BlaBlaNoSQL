/** A full ISO 8601 date-time with a time zone: a number, a bare date, a local time or a 6-digit year are refused. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * True for a string that names one instant whatever the time zone of the server: `2026-12-18T17:42:05Z` or
 * `2026-12-18T18:42:05+01:00`, never `2026-12-18T17:42:05` (read in local time) nor an impossible date.
 * Same rule as backend/models/tripEvent.model.js, which can move to this helper.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isIsoDateTime(value) {
    return typeof value === "string" && ISO_DATE_TIME.test(value) && !Number.isNaN(new Date(value).getTime());
}
