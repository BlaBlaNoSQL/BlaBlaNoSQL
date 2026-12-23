import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createTripController } from "../../controllers/trip.controller.js";

/** Fake response recording the status and the JSON body. */
function fakeRes() {
    const res = { statusCode: 200, body: undefined };
    res.status = (code) => ((res.statusCode = code), res);
    res.json = (body) => ((res.body = body), res);
    res.end = () => ((res.ended = true), res);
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

    it("updates the trip of the URL with the checked body and answers the trip", async () => {
        const update = mock.fn(async () => ({ id: "t1", price: 12 }));
        const res = fakeRes();
        await createTripController({ update }).update({ params: { id: "t1" }, body: { price: 12 } }, res);

        assert.deepEqual(update.mock.calls[0].arguments, ["t1", { price: 12 }]);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body, { id: "t1", price: 12 });
    });

    it("deletes the trip of the URL and answers 204 without a body", async () => {
        const remove = mock.fn(async () => {});
        const res = fakeRes();
        await createTripController({ remove }).remove({ params: { id: "t1" } }, res);

        assert.deepEqual(remove.mock.calls[0].arguments, ["t1"]);
        assert.equal(res.statusCode, 204);
        assert.equal(res.ended, true);
        assert.equal(res.body, undefined);
    });

    it("lists the trips of the driver of the token, one page", async () => {
        const page = { items: [], pagination: { limit: 5, nextCursor: null } };
        const listByDriver = mock.fn(async () => page);
        const res = fakeRes();
        const req = { user: { sub: "driver-1" }, pagination: { limit: 5, cursor: "00ab" } };
        await createTripController({ listByDriver }).listMine(req, res);

        assert.deepEqual(listByDriver.mock.calls[0].arguments, [{ driverId: "driver-1", limit: 5, cursor: "00ab" }]);
        assert.equal(res.body, page);
    });

    it("lets a service error through to errorHandler", async () => {
        const getById = async () => Promise.reject(new Error("boom"));
        await assert.rejects(createTripController({ getById }).getById({ params: { id: "t1" } }, fakeRes()), /boom/);
    });
});
