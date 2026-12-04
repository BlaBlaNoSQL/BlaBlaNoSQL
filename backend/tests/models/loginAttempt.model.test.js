import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createLoginAttemptModel, LOGIN_WINDOW_SECONDS, loginAttemptModel } from "../../models/loginAttempt.model.js";

/** Fake MULTI that records the queued commands and answers exec() with the given replies. */
function fakeMulti(replies) {
    const calls = [];
    const multi = {
        calls,
        incr: (...args) => (calls.push(["incr", ...args]), multi),
        expire: (...args) => (calls.push(["expire", ...args]), multi),
        exec: mock.fn(async () => replies),
    };
    return multi;
}

describe("loginAttemptModel", () => {
    describe("register", () => {
        it("counts the IP and the email in one transaction, the window starting at the first attempt", async () => {
            const multi = fakeMulti([1, 1, 4, 0]);
            const model = createLoginAttemptModel(() => ({ multi: () => multi }));

            const counts = await model.register("203.0.113.7", "9f2c");

            assert.deepEqual(counts, { ip: 1, email: 4 });
            assert.deepEqual(multi.calls, [
                ["incr", "login:attempts:203.0.113.7"],
                ["expire", "login:attempts:203.0.113.7", LOGIN_WINDOW_SECONDS, "NX"],
                ["incr", "login:attempts:email:9f2c"],
                ["expire", "login:attempts:email:9f2c", LOGIN_WINDOW_SECONDS, "NX"],
            ]);
            assert.equal(multi.exec.mock.callCount(), 1);
            assert.equal(LOGIN_WINDOW_SECONDS, 15 * 60);
        });

        it("propagates a Redis failure, so that the login is refused", async () => {
            const multi = fakeMulti([]);
            multi.exec = async () => {
                throw new Error("Connection is closed");
            };
            const model = createLoginAttemptModel(() => ({ multi: () => multi }));

            await assert.rejects(model.register("203.0.113.7", "9f2c"), /Connection is closed/);
        });
    });

    describe("resetEmail", () => {
        it("deletes the email counter only, never the IP counter", async () => {
            const client = { del: mock.fn(async () => 1) };
            const model = createLoginAttemptModel(() => client);

            await model.resetEmail("9f2c");

            assert.equal(client.del.mock.callCount(), 1);
            assert.deepEqual(client.del.mock.calls[0].arguments, ["login:attempts:email:9f2c"]);
        });
    });

    it("fails before connectRedis instead of letting the login through", async () => {
        await assert.rejects(loginAttemptModel.register("203.0.113.7", "9f2c"), TypeError);
    });
});
