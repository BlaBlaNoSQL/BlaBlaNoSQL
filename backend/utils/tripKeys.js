/**
 * Keys of the trip search tables (docs/bases/cassandra.md, "Trajets et réservations").
 * The same functions serve publishing and searching: a trip written with one key and searched with another would land
 * in another partition and never be found. Also used by scripts/seed-trips.js.
 */

const PARIS = "Europe/Paris";

/**
 * Normalized city name, partition key of trips_by_route_date: trimmed, lowercase, accents removed, then every run of
 * characters other than letters and digits replaced by one hyphen, ligatures spelt out ("Saint-Étienne" and " saint  etienne" give
 * "saint-etienne").
 * @param {string} city Display name
 * @returns {string}
 */
export function cityKey(city) {
    return (
        city
            .trim()
            .toLowerCase()
            .normalize("NFD")
            .replace(/\p{Diacritic}/gu, "")
            // Ligatures have no decomposition: without this, "Œuilly" would lose its first letter
            .replace(/œ/g, "oe")
            .replace(/æ/g, "ae")
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "")
    );
}

/** Year, month, day, hour and minute of an instant, read on the Paris clock. */
function parisParts(date) {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: PARIS,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    }).formatToParts(date);
    const get = (type) => Number(parts.find((p) => p.type === type).value);
    return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

/**
 * Departure day in Paris time, as Cassandra expects a date ("YYYY-MM-DD"). A departure at 00:30 in Paris on 18/12 is
 * 23:30 UTC on 17/12, and must come out in the search of 18/12.
 * @param {Date} date
 * @returns {string}
 */
export function parisDay(date) {
    const { year, month, day } = parisParts(date);
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Instant of a wall-clock time in Paris, whatever the daylight saving time.
 * @param {string} day "YYYY-MM-DD"
 * @param {string} time "HH:MM", Paris time
 * @returns {Date}
 */
export function parisTime(day, time) {
    const [year, month, date] = day.split("-").map(Number);
    const [hour, minute] = time.split(":").map(Number);
    const wanted = Date.UTC(year, month - 1, date, hour, minute);
    // Paris is UTC+1 or UTC+2: start from the wanted clock read as UTC, then correct by the offset seen at that instant
    let instant = wanted;
    for (let i = 0; i < 2; i += 1) {
        const seen = parisParts(new Date(instant));
        instant += wanted - Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
    }
    return new Date(instant);
}

/**
 * Day in Paris that comes `offset` days after the given instant's Paris day.
 * @param {Date} from
 * @param {number} offset Days, may be 0
 * @returns {string} "YYYY-MM-DD"
 */
export function parisDayAfter(from, offset) {
    const [year, month, day] = parisDay(from).split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
}
