import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { createUserModel } from "../../models/user.model.js";

const { consistencies } = cassandra.types;

const ACCOUNT = {
    email: "lea@example.com",
    passwordHash: "$2b$12$hash",
    role: "passager",
    firstName: "Léa",
    lastName: "Martin",
};

/** Fake driver client: `answer(query, params, options)` returns the result of each execute call. */
function fakeClient(answer) {
    const execute = mock.fn(async (query, params, options) => answer(query, params, options));
    return { execute };
}

const result = ({ applied = true, rows = [] } = {}) => ({ wasApplied: () => applied, first: () => rows[0] ?? null });

describe("userModel", () => {
    describe("create", () => {
        it("writes users then users_by_email, both as SERIAL lightweight transactions", async () => {
            const client = fakeClient(() => result());
            const id = await createUserModel(() => client).create(ACCOUNT);

            const [first, second] = client.execute.mock.calls.map((call) => call.arguments);
            assert.match(first[0], /^INSERT INTO users \(.*\) IF NOT EXISTS$/);
            assert.match(second[0], /^INSERT INTO users_by_email .* IF NOT EXISTS$/);
            assert.equal(first[1][0].toString(), id);
            assert.deepEqual(second[1].slice(2), ["$2b$12$hash", "passager"]);
            for (const [, , options] of [first, second]) {
                assert.equal(options.prepare, true);
                assert.equal(options.serialConsistency, consistencies.serial);
            }
            assert.equal(client.execute.mock.callCount(), 2);
        });

        it("deletes the users row and returns null when the email is taken", async () => {
            const client = fakeClient((query) => result({ applied: !query.startsWith("INSERT INTO users_by_email") }));
            const id = await createUserModel(() => client).create(ACCOUNT);

            assert.equal(id, null);
            const [query, params] = client.execute.mock.calls[2].arguments;
            assert.match(query, /^DELETE FROM users WHERE user_id = \? IF EXISTS$/);
            assert.equal(params[0], client.execute.mock.calls[0].arguments[1][0]);
        });

        it("after a timeout, keeps the account when the SERIAL read shows our user_id", async () => {
            let userId;
            const client = fakeClient((query, params, options) => {
                if (query.startsWith("INSERT INTO users (")) userId = params[0];
                if (query.startsWith("INSERT INTO users_by_email")) throw new Error("write timeout");
                if (query.startsWith("SELECT")) {
                    assert.equal(options.consistency, consistencies.serial);
                    return result({ rows: [{ user_id: userId }] });
                }
                return result();
            });
            mock.method(console, "error", () => {});

            const id = await createUserModel(() => client).create(ACCOUNT);

            assert.equal(id, userId.toString());
            assert.ok(!client.execute.mock.calls.some((call) => call.arguments[0].startsWith("DELETE")));
            mock.restoreAll();
        });

        it("after a timeout, deletes the users row when the email belongs to someone else", async () => {
            const client = fakeClient((query) => {
                if (query.startsWith("INSERT INTO users_by_email")) throw new Error("write timeout");
                if (query.startsWith("SELECT")) return result({ rows: [{ user_id: cassandra.types.Uuid.random() }] });
                return result();
            });
            mock.method(console, "error", () => {});

            assert.equal(await createUserModel(() => client).create(ACCOUNT), null);
            assert.match(client.execute.mock.calls.at(-1).arguments[0], /^DELETE FROM users/);
            mock.restoreAll();
        });

        it("never deletes the users row when the outcome stays unknown", async () => {
            const client = fakeClient((query) => {
                if (query.startsWith("INSERT INTO users (")) return result();
                throw new Error("unavailable");
            });
            mock.method(console, "error", () => {});

            await assert.rejects(createUserModel(() => client).create(ACCOUNT), /unavailable/);
            assert.ok(!client.execute.mock.calls.some((call) => call.arguments[0].startsWith("DELETE")));
            mock.restoreAll();
        });
    });

    describe("findCredentialsByEmail", () => {
        it("reads users_by_email in LOCAL_QUORUM", async () => {
            const userId = cassandra.types.Uuid.random();
            const client = fakeClient(() => result({ rows: [{ user_id: userId, password_hash: "h", role: "conducteur" }] }));

            const found = await createUserModel(() => client).findCredentialsByEmail("lea@example.com");

            assert.deepEqual(found, { userId: userId.toString(), passwordHash: "h", role: "conducteur" });
            const [query, params, options] = client.execute.mock.calls[0].arguments;
            assert.match(query, /FROM users_by_email WHERE email = \?$/);
            assert.deepEqual(params, ["lea@example.com"]);
            assert.equal(options.consistency, consistencies.localQuorum);
        });

        it("returns null for an unknown email", async () => {
            const client = fakeClient(() => result());
            assert.equal(await createUserModel(() => client).findCredentialsByEmail("nobody@example.com"), null);
        });
    });

    describe("findById", () => {
        it("maps the users row to the profile, without any password", async () => {
            const userId = cassandra.types.Uuid.random();
            const row = { user_id: userId, email: "lea@example.com", role: "passager", first_name: "Léa", last_name: "Martin" };
            const client = fakeClient(() => result({ rows: [row] }));

            const profile = await createUserModel(() => client).findById(userId.toString());

            assert.deepEqual(profile, {
                id: userId.toString(),
                email: "lea@example.com",
                role: "passager",
                firstName: "Léa",
                lastName: "Martin",
            });
            assert.equal(client.execute.mock.calls[0].arguments[2].consistency, consistencies.localQuorum);
        });

        it("returns null for an unknown id", async () => {
            const client = fakeClient(() => result());
            assert.equal(await createUserModel(() => client).findById("00000000-0000-4000-8000-000000000000"), null);
        });
    });
});
