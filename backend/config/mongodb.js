import { MongoClient } from "mongodb";
import { requireEnv } from "./env.js";

/** @type {import("mongodb").Db | undefined} Set by connectMongodb; models read it at query time. */
export let mongoDb;

/** Creates the client from the environment and opens the connection. */
export async function connectMongodb() {
    // Built here, not at import: the constructor throws when the environment is missing (tests, fresh clone)
    const client = new MongoClient(requireEnv("MONGODB_URI"), { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    mongoDb = client.db(requireEnv("MONGODB_DB"));
}
