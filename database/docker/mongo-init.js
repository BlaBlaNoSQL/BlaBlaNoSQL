// Runs once, when the MongoDB volume is empty (docker-entrypoint-initdb.d), after the root user is created.
// Creates the application user, allowed to read and write the application database and nothing else.
const name = process.env.MONGODB_DB;
const user = process.env.MONGODB_USER;
const password = process.env.MONGODB_PASSWORD;

if (!name || !user || !password) {
    throw new Error("MONGODB_DB, MONGODB_USER and MONGODB_PASSWORD must be set in .env");
}

db.getSiblingDB(name).createUser({ user, pwd: password, roles: [{ role: "readWrite", db: name }] });
