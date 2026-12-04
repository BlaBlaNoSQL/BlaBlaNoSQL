import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { connectCassandra } from "../../config/cassandra.js";

describe("connectCassandra", () => {
    it("requires the credentials of the API account", async () => {
        Object.assign(process.env, {
            CASSANDRA_CONTACT_POINTS: "127.0.0.1",
            CASSANDRA_LOCAL_DC: "datacenter1",
            CASSANDRA_KEYSPACE: "blablanosql",
            CASSANDRA_USER: "",
            CASSANDRA_PASSWORD: "",
        });
        await assert.rejects(connectCassandra(), /missing environment variable CASSANDRA_USER/);

        process.env.CASSANDRA_USER = "app";
        await assert.rejects(connectCassandra(), /missing environment variable CASSANDRA_PASSWORD/);
    });
});
