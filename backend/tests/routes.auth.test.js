import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

describe("auth routes", () => {
    let server;
    let baseUrl;

    before(async () => {
        const { app } = await import("../app.js");
        server = app.listen(0);
        await new Promise((resolve) => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(() => server.close());

    it("refuses a refresh without cookie with 401 in the error format", async () => {
        const res = await fetch(`${baseUrl}/api/auth/refresh`, { method: "POST" });
        assert.equal(res.status, 401);
        assert.equal((await res.json()).error.code, "UNAUTHORIZED");
    });

    it("refuses a logout without access token with 401", async () => {
        const res = await fetch(`${baseUrl}/api/auth/logout`, { method: "POST" });
        assert.equal(res.status, 401);
    });
});
