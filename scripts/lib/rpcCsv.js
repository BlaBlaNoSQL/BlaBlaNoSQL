// Reader of the monthly CSV files of the Registre de preuve de covoiturage (data.gouv.fr, Licence Ouverte):
// source, licence and columns in database/open-data.md. One row is one passenger and driver couple (a journey);
// trip_id groups the journeys of one car.

/** Columns read by the import; the file has 27, the others are ignored. */
const COLUMNS = [
    "journey_id",
    "trip_id",
    "journey_start_datetime",
    "journey_start_lat",
    "journey_start_lon",
    "journey_start_town",
    "journey_end_lat",
    "journey_end_lon",
    "journey_end_town",
    "passenger_seats",
    "journey_distance",
];

/**
 * Splits one line of the file: fields separated by ";", text between double quotes ("" stands for one quote).
 * @param {string} line Without its line break
 * @returns {string[]}
 */
export function splitCsvLine(line) {
    const fields = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
        const char = line[i];
        if (quoted) {
            if (char === '"' && line[i + 1] === '"') {
                field += '"';
                i += 1;
            } else if (char === '"') {
                quoted = false;
            } else {
                field += char;
            }
        } else if (char === '"') {
            quoted = true;
        } else if (char === ";") {
            fields.push(field);
            field = "";
        } else {
            field += char;
        }
    }
    fields.push(field);
    return fields;
}

/**
 * Instant of a date of the file, written "2026-11-01T08:10:00+0100" (offset without a colon).
 * @param {string} text
 * @returns {Date | null} null when the text does not have this form
 */
export function parseRpcDateTime(text) {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})([+-])(\d{2}):?(\d{2})$/.exec(text);
    if (!match) return null;
    const date = new Date(`${match[1]}${match[2]}${match[3]}:${match[4]}`);
    return Number.isNaN(date.getTime()) ? null : date;
}

function number(text) {
    const value = Number(text);
    return text !== "" && Number.isFinite(value) ? value : null;
}

/**
 * Journey of one row, or null when the row cannot make a trip (town or coordinates missing, date unreadable, no seat).
 * @param {Record<string, string>} record Fields by column name
 */
export function toJourney(record) {
    const departure = parseRpcDateTime(record.journey_start_datetime);
    const journey = {
        journeyId: record.journey_id,
        tripId: record.trip_id,
        departure,
        origin: {
            city: record.journey_start_town.trim(),
            lat: number(record.journey_start_lat),
            lon: number(record.journey_start_lon),
        },
        destination: {
            city: record.journey_end_town.trim(),
            lat: number(record.journey_end_lat),
            lon: number(record.journey_end_lon),
        },
        seats: number(record.passenger_seats),
        distance: number(record.journey_distance),
    };
    const places = [journey.origin, journey.destination];
    const complete =
        Boolean(journey.journeyId && journey.tripId && departure) &&
        places.every((place) => place.city && place.lat !== null && place.lon !== null) &&
        Number.isInteger(journey.seats) &&
        journey.seats > 0;
    return complete ? journey : null;
}

/**
 * Journeys of a file, read line by line.
 * @param {AsyncIterable<string>} lines Lines of the file, header first
 * @returns {AsyncGenerator<ReturnType<typeof toJourney>>} null for a row left out (see toJourney)
 */
export async function* readJourneys(lines) {
    let positions = null;
    for await (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, "");
        if (line === "") continue;
        const fields = splitCsvLine(line);
        if (!positions) {
            positions = Object.fromEntries(COLUMNS.map((column) => [column, fields.indexOf(column)]));
            const missing = COLUMNS.filter((column) => positions[column] < 0);
            if (missing.length > 0) {
                throw new Error(`not a file of the Registre de preuve de covoiturage: no ${missing.join(", ")}`);
            }
            continue;
        }
        const record = Object.fromEntries(COLUMNS.map((column) => [column, fields[positions[column]] ?? ""]));
        yield toJourney(record);
    }
}
