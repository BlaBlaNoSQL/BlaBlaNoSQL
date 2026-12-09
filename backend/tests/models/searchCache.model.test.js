import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createSearchCacheModel, SEARCH_CACHE_TTL_S, searchCacheKey } from "../../models/searchCache.model.js";

describe("searchCacheKey", () => {
    it("is search: and a SHA-256 in hexadecimal", () => {
        assert.match(searchCacheKey({ from: "limoges" }), /^search:[0-9a-f]{64}$/);
    });

    it("does not depend on the order of the criteria nor on empty values", () => {
        const key = searchCacheKey({ from: "limoges", to: "bordeaux", priceMax: 20 });
        assert.equal(searchCacheKey({ priceMax: 20, to: "bordeaux", from: "limoges" }), key);
        assert.equal(
            searchCacheKey({
                to: "bordeaux",
                seatsMin: undefined,
                luggage: null,
                from: "limoges",
                minRating: "",
                priceMax: 20,
            }),
            key,
        );
    });

    it("differs when a criterion differs, false included", () => {
        const base = { from: "limoges", to: "bordeaux" };
        const keys = new Set([
            searchCacheKey(base),
            searchCacheKey({ ...base, pets: false }),
            searchCacheKey({ ...base, pets: true }),
            searchCacheKey({ ...base, limit: 10 }),
            searchCacheKey({ ...base, sort: "price" }),
        ]);
        assert.equal(keys.size, 5);
    });
});

describe("searchCacheModel", () => {
    function setup(stored = null) {
        const client = { get: mock.fn(async () => stored), set: mock.fn(async () => "OK") };
        return { client, model: createSearchCacheModel(() => client) };
    }

    it("get: parses the stored JSON", async () => {
        const { client, model } = setup(JSON.stringify([{ id: "a" }]));
        assert.deepEqual(await model.get("search:x"), [{ id: "a" }]);
        assert.deepEqual(client.get.mock.calls[0].arguments, ["search:x"]);
    });

    it("get: null when the key is absent or expired", async () => {
        const { model } = setup(null);
        assert.equal(await model.get("search:x"), null);
    });

    it("set: JSON with a 60 s life", async () => {
        const { client, model } = setup();
        await model.set("search:x", []);
        assert.equal(SEARCH_CACHE_TTL_S, 60);
        assert.deepEqual(client.set.mock.calls[0].arguments, ["search:x", "[]", { EX: 60 }]);
    });

    it("fails when Redis is not connected", async () => {
        await assert.rejects(createSearchCacheModel(() => undefined).get("search:x"), /Redis is not connected/);
    });
});
