import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { app } from "../../app.js";

describe("GET /health", () => {
    let server;
    let baseUrl;

    before(async () => {
        server = app.listen(0);
        await new Promise((resolve) => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(() => server.close());

    it("answers 200 with status ok", async () => {
        const res = await fetch(`${baseUrl}/health`);
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { status: "ok" });
    });
});
