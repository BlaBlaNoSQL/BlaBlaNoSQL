/** How dates, prices and seats are written on the screens. Every text is in French. */

const LOCALE = "fr-FR";

const dayShort = new Intl.DateTimeFormat(LOCALE, { weekday: "short", day: "numeric", month: "short" });
const dayLong = new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "long" });
const time = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });
const wholeEuros = new Intl.NumberFormat(LOCALE, { style: "currency", currency: "EUR", minimumFractionDigits: 0 });
const euros = new Intl.NumberFormat(LOCALE, { style: "currency", currency: "EUR" });
const oneDecimal = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const coordinate = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const percent = new Intl.NumberFormat(LOCALE, { style: "percent", maximumFractionDigits: 0 });

/** @param {string} text @returns {string} */
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** @param {string} iso @returns {string} e.g. "Sam. 5 déc." */
export const formatShortDay = (iso) => capitalize(dayShort.format(new Date(iso)));

/** @param {string} iso @returns {string} e.g. "Samedi 5 décembre" */
export const formatLongDay = (iso) => capitalize(dayLong.format(new Date(iso)));

/** @param {string} iso @returns {string} e.g. "07:10" */
export const formatTime = (iso) => time.format(new Date(iso));

/** @param {number} amount @returns {string} e.g. "18 €", "18,50 €" */
export const formatPrice = (amount) => (Number.isInteger(amount) ? wholeEuros : euros).format(amount);

/** @param {number} average @returns {string} e.g. "4,8" */
export const formatRating = (average) => oneDecimal.format(average);

/** @param {number} share Between 0 and 1 @returns {string} e.g. "62 %" */
export const formatPercent = (share) => percent.format(share);

/** @param {{ lat: number, lon: number }} point @returns {string} e.g. "45,648 · 0,156" */
export const formatCoordinates = ({ lat, lon }) => `${coordinate.format(lat)} · ${coordinate.format(lon)}`;

/** @param {number} seatsLeft @returns {string} "Complet", "1 place restante", "3 places restantes" */
export function formatSeatsLeft(seatsLeft) {
    if (seatsLeft === 0) return "Complet";
    return seatsLeft === 1 ? "1 place restante" : `${seatsLeft} places restantes`;
}

/** @param {number} count @param {string} word Singular noun @returns {string} e.g. "2 places" */
export const plural = (count, word) => `${count} ${word}${count > 1 ? "s" : ""}`;

/** @param {{ firstName: string, lastName: string }} person @returns {string} e.g. "Thomas R." */
export function formatShortName({ firstName, lastName }) {
    const initial = Array.from(lastName)[0];
    return initial ? `${firstName} ${initial.toUpperCase()}.` : firstName;
}

/** @param {string} iso @returns {boolean} True when the moment is over */
export const isPast = (iso) => Date.parse(iso) < Date.now();

/** @param {Date} [date] @returns {string} The local day, YYYY-MM-DD (value of an `<input type="date">`) */
export function toDateInputValue(date = new Date()) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
