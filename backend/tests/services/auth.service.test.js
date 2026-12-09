import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import cassandra from "cassandra-driver";
import { errorHandler } from "../../middlewares/errorHandler.js";
import { createAuthService, MAX_LOGIN_ATTEMPTS } from "../../services/auth.service.js";
import { AppError } from "../../utils/AppError.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const PASSWORD = "correct horse";
// Low cost keeps the tests fast; the service itself always hashes with BCRYPT_COST
const HASH = bcrypt.hashSync(PASSWORD, 4);

/** Service with doubles for every dependency; `overrides` replaces some of them. */
function setup(overrides = {}) {
    const deps = {
        users: {
            createUser: mock.fn(async () => {}),
            findByEmail: mock.fn(async () => ({
                userId: USER_ID,
                email: "lea@example.com",
                passwordHash: HASH,
                role: "conducteur",
                status: "active",
            })),
            findById: mock.fn(async () => ({
                userId: USER_ID,
                email: "lea@example.com",
                firstName: "Léa",
                lastName: "Martin",
                role: "conducteur",
                createdAt: new Date(),
            })),
        },
        attempts: {
            register: mock.fn(async () => ({ ip: 1, email: 1 })),
            resetEmail: mock.fn(async () => {}),
        },
        sessions: { open: mock.fn(async () => ({ accessToken: "signed.jwt.token", refreshToken: "refresh-token" })) },
        hashSecret: () => "hmac_secret",
        ...overrides,
    };
    return { deps, service: createAuthService(deps) };
}

const LOGIN = { email: " Lea@Example.com ", password: PASSWORD, ip: "203.0.113.7" };
const REGISTRATION = { email: "lea@example.com", password: PASSWORD, firstName: "Léa", lastName: "Martin", role: "passager" };

describe("authService", () => {
    describe("register", () => {
        const ACCOUNT = {
            email: " Lea@Example.COM",
            password: PASSWORD,
            firstName: " Léa ",
            lastName: "Martin",
            role: "passager",
        };

        it("stores a bcrypt hash and the normalized email, and returns the profile without password", async () => {
            const { deps, service } = setup();
            const profile = await service.register(ACCOUNT);

            const stored = deps.users.createUser.mock.calls[0].arguments[0];
            assert.match(stored.userId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
            assert.deepEqual(profile, {
                id: stored.userId,
                email: "lea@example.com",
                role: "passager",
                firstName: "Léa",
                lastName: "Martin",
            });
            assert.equal(stored.email, "lea@example.com");
            assert.notEqual(stored.passwordHash, PASSWORD);
            assert.ok(await bcrypt.compare(PASSWORD, stored.passwordHash));
            assert.equal(bcrypt.getRounds(stored.passwordHash), 12);
        });

        it("answers 409 when the email is already used", async () => {
            const { deps, service } = setup();
            deps.users.createUser.mock.mockImplementation(async () => {
                throw new AppError(409, "EMAIL_TAKEN", "Email already used");
            });
            await assert.rejects(service.register(ACCOUNT), (err) => err.status === 409 && err.code === "EMAIL_TAKEN");
        });
    });

    describe("login", () => {
        it("opens a session and clears the email counter, not the IP one", async () => {
            const { deps, service } = setup();
            assert.deepEqual(await service.login(LOGIN), { accessToken: "signed.jwt.token", refreshToken: "refresh-token" });
            assert.deepEqual(deps.sessions.open.mock.calls[0].arguments[0], { userId: USER_ID, role: "conducteur" });
            assert.equal(deps.attempts.resetEmail.mock.callCount(), 1);
            assert.equal(deps.users.findByEmail.mock.calls[0].arguments[0], "lea@example.com");
        });

        it("counts the attempt with an HMAC of the email, never the email itself, before reading the account", async () => {
            const order = [];
            const { deps, service } = setup();
            deps.attempts.register.mock.mockImplementation(async () => (order.push("count"), { ip: 1, email: 1 }));
            deps.users.findByEmail.mock.mockImplementation(async () => (order.push("read"), null));

            await assert.rejects(service.login(LOGIN));
            const [ip, emailHmac] = deps.attempts.register.mock.calls[0].arguments;
            assert.equal(ip, "203.0.113.7");
            assert.match(emailHmac, /^[0-9a-f]{64}$/);
            assert.deepEqual(order, ["count", "read"]);
        });

        it("answers the same 401 for an unknown email and a wrong password", async () => {
            const unknown = setup();
            unknown.deps.users.findByEmail.mock.mockImplementation(async () => null);
            const wrong = setup();

            const describeError = (err) => [err.status, err.code, err.message];
            const unknownError = await unknown.service.login(LOGIN).then(assert.fail, describeError);
            const wrongError = await wrong.service
                .login({ ...LOGIN, password: "wrong password" })
                .then(assert.fail, describeError);

            assert.equal(unknownError[0], 401);
            assert.deepEqual(unknownError, wrongError);
            assert.equal(wrong.deps.attempts.resetEmail.mock.callCount(), 0);
        });

        it("answers 403 for a banned account with the right password, without opening a session", async () => {
            const { deps, service } = setup();
            const account = await deps.users.findByEmail();
            deps.users.findByEmail.mock.mockImplementation(async () => ({ ...account, status: "banned" }));

            await assert.rejects(service.login(LOGIN), (err) => err.status === 403 && err.code === "FORBIDDEN");
            assert.equal(deps.sessions.open.mock.callCount(), 0);
        });

        it("answers 401, not 403, for a banned account with a wrong password", async () => {
            const { deps, service } = setup();
            const account = await deps.users.findByEmail();
            deps.users.findByEmail.mock.mockImplementation(async () => ({ ...account, status: "banned" }));

            await assert.rejects(service.login({ ...LOGIN, password: "wrong password" }), (err) => err.status === 401);
        });

        it(`answers 429 once the IP or the email goes over ${MAX_LOGIN_ATTEMPTS} attempts, without reading the account`, async () => {
            for (const counts of [
                { ip: MAX_LOGIN_ATTEMPTS + 1, email: 1 },
                { ip: 1, email: MAX_LOGIN_ATTEMPTS + 1 },
            ]) {
                const { deps, service } = setup();
                deps.attempts.register.mock.mockImplementation(async () => counts);
                await assert.rejects(service.login(LOGIN), (err) => err.status === 429);
                assert.equal(deps.users.findByEmail.mock.callCount(), 0);
            }
        });

        it(`still accepts the ${MAX_LOGIN_ATTEMPTS}th attempt`, async () => {
            const { deps, service } = setup();
            deps.attempts.register.mock.mockImplementation(async () => ({ ip: MAX_LOGIN_ATTEMPTS, email: MAX_LOGIN_ATTEMPTS }));
            assert.ok((await service.login(LOGIN)).accessToken);
        });

        it("answers 503 when Redis does not answer, without reading the account", async () => {
            mock.method(console, "error", () => {});
            const { deps, service } = setup();
            deps.attempts.register.mock.mockImplementation(() => Promise.reject(new Error("ECONNREFUSED")));

            await assert.rejects(service.login(LOGIN), (err) => err.status === 503);
            assert.equal(deps.users.findByEmail.mock.callCount(), 0);
            mock.restoreAll();
        });
    });

    describe("Cassandra outage", () => {
        it("answers 503 on register, login and profile when no Cassandra host answers", async () => {
            mock.method(console, "error", () => {});
            const down = () => Promise.reject(new cassandra.errors.NoHostAvailableError({}));
            const { deps, service } = setup();
            for (const method of ["createUser", "findByEmail", "findById"]) deps.users[method].mock.mockImplementation(down);

            await assert.rejects(service.register(REGISTRATION), (err) => err.status === 503);
            await assert.rejects(service.login(LOGIN), (err) => err.status === 503);
            await assert.rejects(service.getProfile(USER_ID), (err) => err.status === 503);
            mock.restoreAll();
        });
    });

    describe("getProfile", () => {
        it("returns the profile of the token owner", async () => {
            const { deps, service } = setup();
            assert.deepEqual(await service.getProfile(USER_ID), {
                id: USER_ID,
                email: "lea@example.com",
                role: "conducteur",
                firstName: "Léa",
                lastName: "Martin",
            });
            assert.equal(deps.users.findById.mock.calls[0].arguments[0], USER_ID);
        });

        it("answers 404 when the account no longer exists", async () => {
            const { deps, service } = setup();
            deps.users.findById.mock.mockImplementation(async () => null);
            await assert.rejects(service.getProfile(USER_ID), (err) => err.status === 404);
        });

        it("lets the model error for a malformed sub through, so that it ends as a logged 500 and never a 404", async (t) => {
            const logError = t.mock.method(console, "error", () => {});
            const bug = new Error("findById expects a uuid");
            const { deps, service } = setup();
            deps.users.findById.mock.mockImplementation(async () => Promise.reject(bug));

            const err = await service.getProfile("not-a-uuid").catch((e) => e);
            assert.equal(err, bug);

            // What the client then receives, through the only error exit of the API
            const res = { status: mock.fn(() => res), json: mock.fn() };
            errorHandler(err, {}, res, () => {});
            assert.equal(res.status.mock.calls[0].arguments[0], 500);
            assert.equal(res.json.mock.calls[0].arguments[0].error.code, "INTERNAL_ERROR");
            assert.equal(logError.mock.calls[0].arguments[0], bug);
        });
    });
});
