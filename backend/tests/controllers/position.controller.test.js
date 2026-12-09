import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { createPositionController } from "../../controllers/position.controller.js";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const POSITION = { lat: 45.8, lon: 1.26, speed: 90, ts: "2026-12-18T10:00:00.000Z", progress: 0.4 };

/** Fake response recording the status and the JSON body. */
function fakeRes() {
    const res = { statusCode: 200, body: undefined };
    res.status = (code) => ((res.statusCode = code), res);
    res.json = (body) => ((res.body = body), res);
    return res;
}

describe("positionController", () => {
    it("records the point for the trip of the URL and answers 201", async () => {
        const record = mock.fn(async () => POSITION);
        const res = fakeRes();
        const body = { lat: 45.8, lon: 1.26 };
        await createPositionController({ record }).record({ params: { id: TRIP_ID }, body }, res);

        assert.deepEqual(record.mock.calls[0].arguments, [TRIP_ID, body]);
        assert.equal(res.statusCode, 201);
        assert.equal(res.body, POSITION);
    });

    it("answers the current position", async () => {
        const getCurrent = mock.fn(async () => POSITION);
        const res = fakeRes();
        await createPositionController({ getCurrent }).current({ params: { id: TRIP_ID } }, res);

        assert.equal(getCurrent.mock.calls[0].arguments[0], TRIP_ID);
        assert.equal(res.body, POSITION);
    });

    it("wraps the history in items and passes the range", async () => {
        const getHistory = mock.fn(async () => [POSITION]);
        const res = fakeRes();
        const query = { from: "2026-12-18T08:00:00Z", to: undefined };
        await createPositionController({ getHistory }).history({ params: { id: TRIP_ID }, query }, res);

        assert.deepEqual(getHistory.mock.calls[0].arguments, [TRIP_ID, query]);
        assert.deepEqual(res.body, { items: [POSITION] });
    });

    it("lets a service error through to errorHandler", async () => {
        const getCurrent = async () => Promise.reject(new Error("boom"));
        await assert.rejects(createPositionController({ getCurrent }).current({ params: { id: TRIP_ID } }, fakeRes()), /boom/);
    });
});
