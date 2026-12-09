/** A full ISO 8601 date-time with a time zone: a number, a bare date, a local time or a 6-digit year are refused. */
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/** Number of days of a month (1 to 12), leap years included; setUTCFullYear, since Date.UTC reads 0 to 99 as 1900 to 1999. */
function daysInMonth(year, month) {
    const date = new Date(0);
    date.setUTCFullYear(year, month, 0);
    return date.getUTCDate();
}

/**
 * True for a string that names one instant whatever the time zone of the server: `2026-12-18T17:42:05Z` or
 * `2026-12-18T18:42:05+01:00`, never `2026-12-18T17:42:05` (read in local time). The calendar is checked as written:
 * `2026-02-30` or `24:00`, which JavaScript would silently move to the next day, are refused.
 * Same format as backend/models/tripEvent.model.js, which can move to this helper.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isIsoDateTime(value) {
    const match = typeof value === "string" ? ISO_DATE_TIME.exec(value) : null;
    if (!match) return false;
    const [year, month, day, hour, minute, second = 0, offsetHour = 0, offsetMinute = 0] = match
        .slice(1)
        .map((part) => (part === undefined ? undefined : Number(part)));
    return (
        month >= 1 &&
        month <= 12 &&
        day >= 1 &&
        day <= daysInMonth(year, month) &&
        hour <= 23 &&
        minute <= 59 &&
        second <= 59 &&
        offsetHour <= 23 &&
        offsetMinute <= 59
    );
}
