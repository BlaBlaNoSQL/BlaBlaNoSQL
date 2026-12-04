// Healthcheck of the mongodb service: initiates the single-node replica set on the first run (reported unhealthy),
// then reports healthy once the node is primary.
try {
    quit(rs.status().myState === 1 ? 0 : 1);
} catch (error) {
    rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "localhost:27017" }] });
    quit(1);
}
