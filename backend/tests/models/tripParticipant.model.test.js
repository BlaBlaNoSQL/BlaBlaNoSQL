import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { createTripParticipantModel, tripParticipantModel } from "../../models/tripParticipant.model.js";

const { consistencies } = cassandra.types;

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function fakeClient(row) {
    return { execute: mock.fn(async () => ({ first: () => row ?? null })) };
}

describe("tripParticipantModel", () => {
    it("reads the booking of the user on the trip in bookings_by_trip at LOCAL_QUORUM", async () => {
        const client = fakeClient({ status: "confirmed" });
        assert.equal(await createTripParticipantModel(() => client).findBookingStatus(TRIP_ID, USER_ID), "confirmed");

        const [query, params, options] = client.execute.mock.calls[0].arguments;
        assert.match(query, /FROM bookings_by_trip WHERE trip_id = \? AND user_id = \?/);
        assert.deepEqual(params.map(String), [TRIP_ID, USER_ID]);
        assert.equal(options.prepare, true);
        assert.equal(options.consistency, consistencies.localQuorum);
    });

    it("returns null without a booking", async () => {
        assert.equal(await createTripParticipantModel(() => fakeClient()).findBookingStatus(TRIP_ID, USER_ID), null);
    });

    it("returns null for an id that is not a UUID, without reading Cassandra", async () => {
        const client = fakeClient({ status: "confirmed" });
        assert.equal(await createTripParticipantModel(() => client).findBookingStatus(TRIP_ID, "admin"), null);
        assert.equal(client.execute.mock.callCount(), 0);
    });

    it("fails before connectCassandra instead of answering no booking", async () => {
        await assert.rejects(tripParticipantModel.findBookingStatus(TRIP_ID, USER_ID), TypeError);
    });
});
