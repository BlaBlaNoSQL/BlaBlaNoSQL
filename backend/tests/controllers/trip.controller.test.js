import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createTripController } from "../../controllers/trip.controller.js";

/** Fake response recording the status and the JSON body. */
function fakeRes() {
    const res = { statusCode: 200, body: undefined };
    res.status = (code) => ((res.statusCode = code), res);
    res.json = (body) => ((res.body = body), res);
    return res;
}

describe("tripController", () => {
    it("publishes for the driver of the token, never one from the body, and answers 201", async () => {
        const trip = { id: "t1" };
        const publish = mock.fn(async () => trip);
        const res = fakeRes();
        const body = { price: 10 };
        await createTripController({ publish }).publish({ user: { sub: "driver-1" }, body }, res);

        assert.deepEqual(publish.mock.calls[0].arguments, ["driver-1", body]);
        assert.equal(res.statusCode, 201);
        assert.equal(res.body, trip);
    });

    it("answers the detail of the trip of the URL", async () => {
        const getById = mock.fn(async () => ({ id: "t1" }));
        const res = fakeRes();
        await createTripController({ getById }).getById({ params: { id: "t1" } }, res);

        assert.equal(getById.mock.calls[0].arguments[0], "t1");
        assert.deepEqual(res.body, { id: "t1" });
    });

    it("wraps the search results in items", async () => {
        const query = { from: "Limoges" };
        const search = mock.fn(async () => [{ id: "t1" }]);
        const res = fakeRes();
        await createTripController({ search }).search({ query }, res);

        assert.equal(search.mock.calls[0].arguments[0], query);
        assert.deepEqual(res.body, { items: [{ id: "t1" }] });
    });

    it("lets a service error through to errorHandler", async () => {
        const getById = async () => Promise.reject(new Error("boom"));
        await assert.rejects(createTripController({ getById }).getById({ params: { id: "t1" } }, fakeRes()), /boom/);
    });
});
