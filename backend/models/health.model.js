import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { mongoDb } from "../config/mongodb.js";
import { redisClient } from "../config/redis.js";

/** One light query per database (Q0 in docs/bases/requetes.md); each one rejects when its database does not answer. */
export const healthModel = {
    async cassandra(client = cassandraClient) {
        if (!client) throw new Error("not connected");
        await client.execute("SELECT release_version FROM system.local", [], {
            prepare: true,
            consistency: cassandra.types.consistencies.one,
        });
    },

    async redis(client = redisClient) {
        // While reconnecting, node-redis would queue the command instead of failing
        if (!client?.isReady) throw new Error("not connected");
        await client.ping();
    },

    async mongodb(db = mongoDb) {
        if (!db) throw new Error("not connected");
        await db.command({ ping: 1 });
    },
};
