import cassandra from "cassandra-driver";
import { AppError } from "./AppError.js";

const { errors, types } = cassandra;
const { responseErrorCodes: codes } = types;

/** Server answers that mean "not enough replicas right now", not a bug in the query. */
const OUTAGE_CODES = new Set([
    codes.unavailableException,
    codes.overloaded,
    codes.isBootstrapping,
    codes.readTimeout,
    codes.writeTimeout,
]);

/**
 * A write timeout or a client timeout leaves a write in doubt: it may have been applied, and a lightweight transaction
 * may even be committed later. Any other error is a certain failure (refused, or never sent).
 * @param {unknown} err
 */
export function isUnknownOutcome(err) {
    return (
        err instanceof errors.OperationTimedOutError || (err instanceof errors.ResponseError && err.code === codes.writeTimeout)
    );
}

/** @param {unknown} err */
export function isCassandraOutage(err) {
    return (
        err instanceof errors.NoHostAvailableError ||
        err instanceof errors.OperationTimedOutError ||
        (err instanceof errors.ResponseError && OUTAGE_CODES.has(err.code))
    );
}

/**
 * Runs a Cassandra operation and turns an outage into 503. Any other error (AppError such as EMAIL_TAKEN, bad query)
 * goes through unchanged: a broken query must stay a visible 500, not look like a down database.
 * @template T
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
export async function withCassandra(operation) {
    try {
        return await operation();
    } catch (err) {
        if (!isCassandraOutage(err)) throw err;
        console.error(`Cassandra: ${err.message}`);
        throw AppError.serviceUnavailable();
    }
}
