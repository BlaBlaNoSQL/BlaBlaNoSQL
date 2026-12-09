import { MongoNetworkError, MongoNotConnectedError, MongoServerSelectionError, MongoTopologyClosedError } from "mongodb";
import { AppError } from "./AppError.js";

/** Thrown by a model when connectMongodb has not run, or failed: the database is down for the caller. */
export class MongoUnavailableError extends Error {
    constructor() {
        super("MongoDB is not connected: call connectMongodb first");
        this.name = "MongoUnavailableError";
    }
}

/**
 * Errors that mean "MongoDB cannot be reached right now", not a bug in the query. MongoNetworkTimeoutError is a
 * MongoNetworkError.
 * @param {unknown} err
 */
export function isMongoOutage(err) {
    return (
        err instanceof MongoUnavailableError ||
        err instanceof MongoServerSelectionError ||
        err instanceof MongoNetworkError ||
        err instanceof MongoNotConnectedError ||
        err instanceof MongoTopologyClosedError
    );
}

/**
 * Runs a MongoDB operation and turns an outage into 503. Any other error goes through unchanged: a broken query must
 * stay a visible 500, not look like a down database (same rule as withCassandra).
 * @template T
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
export async function withMongo(operation) {
    try {
        return await operation();
    } catch (err) {
        if (!isMongoOutage(err)) throw err;
        console.error(`MongoDB: ${err.message}`);
        throw AppError.serviceUnavailable();
    }
}
