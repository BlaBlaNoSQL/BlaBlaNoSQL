import cassandra from "cassandra-driver";
import { requireEnv } from "./env.js";

/** @type {cassandra.Client | undefined} Set by connectCassandra; models read it at query time. */
export let cassandraClient;

/** Creates the client from the environment and opens the connection. */
export async function connectCassandra() {
    // Built here, not at import: the constructor throws when the environment is missing (tests, fresh clone)
    cassandraClient = new cassandra.Client({
        contactPoints: requireEnv("CASSANDRA_CONTACT_POINTS").split(","),
        localDataCenter: requireEnv("CASSANDRA_LOCAL_DC"),
        keyspace: requireEnv("CASSANDRA_KEYSPACE"),
        authProvider: new cassandra.auth.PlainTextAuthProvider(requireEnv("CASSANDRA_USER"), requireEnv("CASSANDRA_PASSWORD")),
    });
    await cassandraClient.connect();
}
