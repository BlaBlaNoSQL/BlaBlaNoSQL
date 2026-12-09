import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { createUserModel, userModel } from "../../models/user.model.js";
import { AppError } from "../../utils/AppError.js";

const { consistencies, responseErrorCodes, Uuid } = cassandra.types;

const USER_ID = "d0000000-0000-4000-8000-000000000001";
const OTHER_ID = "d0000000-0000-4000-8000-000000000002";
const CREATED_AT = new Date("2026-12-01T09:00:00Z");

const NEW_USER = {
    userId: USER_ID,
    email: "camille@example.test",
    passwordHash: "$2b$12$hash",
    role: "passager",
    firstName: "Camille",
    lastName: "Passager",
};

/** Fake ResultSet: the two driver methods the model uses. */
function result({ row, applied = true } = {}) {
    return { first: () => row ?? null, wasApplied: () => applied };
}

/** Fake client answering each execute() with the next response; an Error response is thrown. */
function fakeClient(...responses) {
    const queue = [...responses];
    return {
        execute: mock.fn(async () => {
            const next = queue.shift() ?? result();
            if (next instanceof Error) throw next;
            return next;
        }),
    };
}

const calls = (client) => client.execute.mock.calls.map((c) => c.arguments);
const writeTimeout = () => new cassandra.errors.ResponseError(responseErrorCodes.writeTimeout, "write timeout");

describe("userModel", () => {
    describe("findByEmail", () => {
        it("reads users_by_email at LOCAL_QUORUM and returns the login fields in camelCase", async () => {
            const row = {
                user_id: Uuid.fromString(USER_ID),
                email: "camille@example.test",
                password_hash: "$2b$12$hash",
                role: "passager",
                status: "active",
            };
            const client = fakeClient(result({ row }));

            const user = await createUserModel(() => client).findByEmail("camille@example.test");

            assert.deepEqual(user, {
                userId: USER_ID,
                email: "camille@example.test",
                passwordHash: "$2b$12$hash",
                role: "passager",
                status: "active",
            });
            const [query, params, options] = calls(client)[0];
            assert.match(query, /FROM users_by_email WHERE email = \?$/);
            assert.deepEqual(params, ["camille@example.test"]);
            assert.deepEqual(options, { prepare: true, consistency: consistencies.localQuorum });
        });

        it("returns null for an unknown email", async () => {
            const client = fakeClient(result());

            assert.equal(await createUserModel(() => client).findByEmail("nobody@example.test"), null);
        });

        it("lets a Cassandra error through", async () => {
            const client = fakeClient(new Error("NoHostAvailableError"));

            await assert.rejects(createUserModel(() => client).findByEmail("camille@example.test"), /NoHostAvailable/);
        });
    });

    describe("findById", () => {
        it("reads users by uuid and returns the profile without password hash or status", async () => {
            const row = {
                user_id: Uuid.fromString(USER_ID),
                email: "camille@example.test",
                first_name: "Camille",
                last_name: "Passager",
                role: "passager",
                created_at: CREATED_AT,
            };
            const client = fakeClient(result({ row }));

            const user = await createUserModel(() => client).findById(USER_ID);

            assert.deepEqual(user, {
                userId: USER_ID,
                email: "camille@example.test",
                firstName: "Camille",
                lastName: "Passager",
                role: "passager",
                createdAt: CREATED_AT,
            });
            const [query, params, options] = calls(client)[0];
            assert.match(query, /^SELECT user_id, email, first_name, last_name, role, created_at FROM users WHERE/);
            assert.doesNotMatch(query, /password_hash|status/);
            assert.ok(params[0] instanceof Uuid);
            assert.equal(params[0].toString(), USER_ID);
            assert.deepEqual(options, { prepare: true, consistency: consistencies.localQuorum });
        });

        it("returns null for an unknown id", async () => {
            const client = fakeClient(result());

            assert.equal(await createUserModel(() => client).findById(USER_ID), null);
        });

        it("accepts an uppercase uuid", async () => {
            const client = fakeClient(result());

            await createUserModel(() => client).findById(USER_ID.toUpperCase());
            assert.equal(calls(client)[0][1][0].toString(), USER_ID);
        });

        for (const badId of ["not-a-uuid", "", `${USER_ID}0`, "d0000000-0000-4000-8000-00000000000z", undefined, 42]) {
            it(`throws an untyped error without reading Cassandra for the id ${JSON.stringify(badId)}`, async () => {
                const client = fakeClient();

                await assert.rejects(createUserModel(() => client).findById(badId), (err) => {
                    // Untyped on purpose: errorHandler logs it and answers a generic 500, never a 404
                    assert.ok(!(err instanceof AppError));
                    assert.equal(err.message, "findById expects a uuid");
                    return true;
                });
                assert.equal(client.execute.mock.callCount(), 0);
            });
        }
    });

    describe("createUser", () => {
        const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };

        it("writes users then users_by_email, both IF NOT EXISTS with SERIAL, and creates the account active", async () => {
            const client = fakeClient(result(), result());

            assert.equal(await createUserModel(() => client).createUser(NEW_USER), undefined);

            const [users, byEmail] = calls(client);
            assert.match(users[0], /^INSERT INTO users \(.*\) IF NOT EXISTS$/);
            assert.equal(users[1][0].toString(), USER_ID);
            assert.deepEqual(users[1].slice(1, 5), ["camille@example.test", "passager", "Camille", "Passager"]);
            assert.ok(users[1][5] instanceof Date);
            assert.deepEqual(users[2], LWT);

            assert.match(byEmail[0], /^INSERT INTO users_by_email .*'active'\) IF NOT EXISTS$/);
            assert.deepEqual(byEmail[1].slice(0, 1), ["camille@example.test"]);
            assert.equal(byEmail[1][1].toString(), USER_ID);
            assert.deepEqual(byEmail[1].slice(2), ["$2b$12$hash", "passager"]);
            assert.deepEqual(byEmail[2], LWT);
            assert.equal(client.execute.mock.callCount(), 2);
        });

        it("removes its users row and throws 409 EMAIL_TAKEN when the email is already used", async () => {
            const client = fakeClient(result(), result({ applied: false }), result());

            await assert.rejects(createUserModel(() => client).createUser(NEW_USER), (err) => {
                assert.ok(err instanceof AppError);
                assert.equal(err.status, 409);
                assert.equal(err.code, "EMAIL_TAKEN");
                return true;
            });
            const [query, params, options] = calls(client)[2];
            assert.equal(query, "DELETE FROM users WHERE user_id = ? IF EXISTS");
            assert.equal(params[0].toString(), USER_ID);
            assert.deepEqual(options, LWT);
        });

        it("still answers 409 and logs when the cleanup of the users row fails", async (t) => {
            const logError = t.mock.method(console, "error", () => {});
            const client = fakeClient(result(), result({ applied: false }), new Error("Unavailable"));

            await assert.rejects(createUserModel(() => client).createUser(NEW_USER), { code: "EMAIL_TAKEN" });
            assert.match(logError.mock.calls[0].arguments[0], /users row .* left after a failed registration: Unavailable/);
        });

        it("stops before users_by_email when the users row already exists", async () => {
            const client = fakeClient(result({ applied: false }));

            await assert.rejects(createUserModel(() => client).createUser(NEW_USER), (err) => {
                // Untyped on purpose: errorHandler logs it and answers a generic 500
                assert.ok(!(err instanceof AppError));
                assert.match(err.message, /already exists/);
                return true;
            });
            assert.equal(client.execute.mock.callCount(), 1);
        });

        // "d00000000-000-4000-8000-000000000001" has 36 characters and 4 dashes, but in the wrong places
        for (const badId of ["not-a-uuid", "", "d00000000-000-4000-8000-000000000001", undefined, 42]) {
            it(`throws an untyped error without writing anything for the id ${JSON.stringify(badId)}`, async () => {
                const client = fakeClient();

                await assert.rejects(createUserModel(() => client).createUser({ ...NEW_USER, userId: badId }), (err) => {
                    assert.ok(!(err instanceof AppError));
                    assert.equal(err.message, "createUser expects a uuid");
                    return true;
                });
                assert.equal(client.execute.mock.callCount(), 0);
            });
        }

        it("accepts an uppercase uuid", async () => {
            const client = fakeClient(result(), result());

            await createUserModel(() => client).createUser({ ...NEW_USER, userId: USER_ID.toUpperCase() });
            assert.equal(calls(client)[0][1][0].toString(), USER_ID);
        });

        describe("after a timeout on users_by_email (outcome unknown)", () => {
            it("succeeds when the SERIAL read shows the email is ours", async () => {
                const owner = result({ row: { user_id: Uuid.fromString(USER_ID) } });
                const client = fakeClient(result(), writeTimeout(), owner);

                assert.equal(await createUserModel(() => client).createUser(NEW_USER), undefined);

                const [query, params, options] = calls(client)[2];
                assert.equal(query, "SELECT user_id FROM users_by_email WHERE email = ?");
                assert.deepEqual(params, ["camille@example.test"]);
                assert.deepEqual(options, { prepare: true, consistency: consistencies.serial });
                assert.equal(client.execute.mock.callCount(), 3);
            });

            it("succeeds without deleting when the id was given in uppercase", async () => {
                const owner = result({ row: { user_id: Uuid.fromString(USER_ID) } });
                const client = fakeClient(result(), writeTimeout(), owner);
                const user = { ...NEW_USER, userId: USER_ID.toUpperCase() };

                assert.equal(await createUserModel(() => client).createUser(user), undefined);
                assert.equal(client.execute.mock.callCount(), 3);
            });

            it("removes its users row and throws 409 when another account owns the email", async () => {
                const owner = result({ row: { user_id: Uuid.fromString(OTHER_ID) } });
                const client = fakeClient(result(), writeTimeout(), owner, result());

                await assert.rejects(createUserModel(() => client).createUser(NEW_USER), { status: 409, code: "EMAIL_TAKEN" });
                assert.match(calls(client)[3][0], /^DELETE FROM users/);
                assert.equal(client.execute.mock.callCount(), 4);
            });

            it("removes its users row and rethrows the timeout when the email is still free", async () => {
                const timeout = writeTimeout();
                const client = fakeClient(result(), timeout, result(), result());

                await assert.rejects(createUserModel(() => client).createUser(NEW_USER), (err) => err === timeout);
                assert.match(calls(client)[3][0], /^DELETE FROM users/);
            });

            it("treats a client-side timeout the same way", async () => {
                const owner = result({ row: { user_id: Uuid.fromString(USER_ID) } });
                const timeout = new cassandra.errors.OperationTimedOutError("client timeout", "127.0.0.1:9042");
                const client = fakeClient(result(), timeout, owner);

                assert.equal(await createUserModel(() => client).createUser(NEW_USER), undefined);
            });
        });

        it("lets any other Cassandra error through without reading back or deleting", async () => {
            const unavailable = new cassandra.errors.ResponseError(responseErrorCodes.unavailableException, "unavailable");
            const client = fakeClient(result(), unavailable);

            await assert.rejects(createUserModel(() => client).createUser(NEW_USER), (err) => err === unavailable);
            assert.equal(client.execute.mock.callCount(), 2);
        });
    });

    it("fails before connectCassandra instead of answering no user", async () => {
        await assert.rejects(userModel.findByEmail("camille@example.test"), TypeError);
    });
});
