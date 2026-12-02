/**
 * Reads a required environment variable.
 * @param {string} name
 * @returns {string}
 */
export function requireEnv(name) {
    const value = process.env[name];
    if (!value) throw new Error(`missing environment variable ${name} (see .env.example)`);
    return value;
}
