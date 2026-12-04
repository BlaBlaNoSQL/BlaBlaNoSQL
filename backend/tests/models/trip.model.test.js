import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tripModel } from "../../models/trip.model.js";

describe("tripModel (mock)", () => {
    it("finds a trip by id", async () => {
        const trip = await tripModel.findById("11111111-1111-4111-8111-111111111111");
        assert.equal(trip.to, "Bordeaux");
    });

    it("returns null for an unknown id", async () => {
        assert.equal(await tripModel.findById("unknown"), null);
    });

    it("returns copies, so callers cannot alter the mock data", async () => {
        (await tripModel.findAll())[0].seatsLeft = 99;
        assert.equal((await tripModel.findAll())[0].seatsLeft, 2);
    });
});
