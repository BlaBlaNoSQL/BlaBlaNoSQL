import { countReplayDays, MAX_REPLAY_DAYS } from "../models/positionHistory.model.js";
import { AppError } from "../utils/AppError.js";
import { isIsoDateTime } from "../utils/isIsoDateTime.js";
import { checkFields, validateBody } from "./validate.js";

/** A road vehicle: anything faster is a broken GPS or a broken simulator. */
export const SPEED_MAX_KMH = 300;
/** Clock skew allowed between the sender and the API: a point further ahead would mask the next real ones. */
export const FUTURE_TOLERANCE_MS = 60_000;

const isNumberIn = (value, min, max) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const optional = (check) => (value) => (value === undefined ? null : check(value));
const DATE_TIME_MESSAGE = "Must be an ISO 8601 date-time with a time zone, such as 2026-12-18T08:00:00Z";

function checkTs(ts) {
    if (!isIsoDateTime(ts)) return DATE_TIME_MESSAGE;
    return Date.parse(ts) <= Date.now() + FUTURE_TOLERANCE_MS ? null : "Must not be in the future";
}

/** POST /trips/:id/positions: one point, `{ lat, lon, speed?, ts? }`. */
export const validateRecordPosition = validateBody({
    lat: (lat) => (isNumberIn(lat, -90, 90) ? null : "Must be a number between -90 and 90"),
    lon: (lon) => (isNumberIn(lon, -180, 180) ? null : "Must be a number between -180 and 180"),
    speed: optional((speed) => (isNumberIn(speed, 0, SPEED_MAX_KMH) ? null : `Must be a number from 0 to ${SPEED_MAX_KMH}`)),
    ts: optional(checkTs),
});

/**
 * GET /trips/:id/positions: optional `from` and `to`, at most MAX_REPLAY_DAYS UTC days apart (counted as the history
 * model counts them; `to` defaults to now). Express 5 makes req.query a getter, hence the own property that replaces it.
 * @type {import("express").RequestHandler}
 */
export const validatePositionRange = (req, res, next) => {
    const isDateTime = optional((value) => (isIsoDateTime(value) ? null : DATE_TIME_MESSAGE));
    const { from, to } = checkFields(req.query, { from: isDateTime, to: isDateTime });
    if (from !== undefined) {
        const end = to ?? new Date().toISOString();
        if (Date.parse(from) > Date.parse(end)) {
            throw AppError.validation("Invalid payload", [{ field: "from", message: "Must not be after to" }]);
        }
        if (countReplayDays(from, end) > MAX_REPLAY_DAYS) {
            throw AppError.validation("Invalid payload", [
                { field: "from", message: `The range covers at most ${MAX_REPLAY_DAYS} UTC days` },
            ]);
        }
    }
    Object.defineProperty(req, "query", { value: { from, to } });
    next();
};
