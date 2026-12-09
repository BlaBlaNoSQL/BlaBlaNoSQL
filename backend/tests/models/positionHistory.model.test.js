import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import {
    countReplayDays,
    createPositionHistoryModel,
    MAX_POSITIONS_PER_BATCH,
    MAX_REPLAY_DAYS,
    positionHistoryModel,
} from "../../models/positionHistory.model.js";

const { consistencies, LocalDate, Uuid } = cassandra.types;

const TRIP_ID = "e0000000-0000-4000-8000-000000000001";
const AT_ONE = { prepare: true, consistency: consistencies.one };

/** Fake ResultSet: iterated with for await, like the driver's (which fetches the next pages itself). */
function rows(...list) {
    return {
        async *[Symbol.asyncIterator]() {
            yield* list;
        },
    };
}

/** Fake client answering each execute() with the next response; an Error response is thrown. */
function fakeClient(...responses) {
    const queue = [...responses];
    return {
        execute: mock.fn(async () => {
            const next = queue.shift() ?? rows();
            if (next instanceof Error) throw next;
            return next;
        }),
    };
}

const calls = (client) => client.execute.mock.calls.map((c) => c.arguments);
const row = (ts, lat = 45.83, lon = 1.26, speed = 87) => ({ ts: new Date(ts), lat, lon, speed });

describe("positionHistoryModel", () => {
    it("is built on the shared Cassandra client", () => {
        assert.equal(typeof positionHistoryModel.saveMany, "function");
        assert.equal(typeof positionHistoryModel.findRange, "function");
    });

    describe("saveMany", () => {
        it("inserts every point at ONE, with its UTC day as partition, and never reads first", async () => {
            const client = fakeClient();
            await createPositionHistoryModel(() => client).saveMany(TRIP_ID, [
                { lat: 45.83, lon: 1.26, speed: 87, ts: "2026-12-18T17:42:05Z" },
                { lat: 45.84, lon: 1.27, speed: 90, ts: "2026-12-18T17:42:10Z" },
            ]);

            assert.equal(client.execute.mock.callCount(), 2);
            for (const [query, , options] of calls(client)) {
                assert.match(query, /^INSERT INTO positions_by_trip \(trip_id, day, ts, lat, lon, speed\) VALUES/);
                assert.doesNotMatch(query, /SELECT|IF NOT EXISTS|BATCH/);
                assert.deepEqual(options, AT_ONE);
            }
            const [, params] = calls(client)[0];
            assert.ok(params[0].equals(Uuid.fromString(TRIP_ID)));
            assert.ok(params[1].equals(LocalDate.fromString("2026-12-18")));
            assert.deepEqual(params.slice(2), [new Date("2026-12-18T17:42:05Z"), 45.83, 1.26, 87]);
        });

        it("puts the points of a batch that spans midnight UTC in two partitions", async () => {
            const client = fakeClient();
            await createPositionHistoryModel(() => client).saveMany(TRIP_ID, [
                { lat: 45, lon: 1, speed: 80, ts: "2026-12-18T23:59:59.999Z" },
                { lat: 45, lon: 1, speed: 80, ts: "2026-12-19T00:00:00.000Z" },
            ]);

            const days = calls(client).map(([, params]) => params[1].toString());
            assert.deepEqual(days, ["2026-12-18", "2026-12-19"]);
        });

        it("uses the UTC date, not the local one, for a time with an offset", async () => {
            const client = fakeClient();
            await createPositionHistoryModel(() => client).saveMany(TRIP_ID, [
                { lat: 45, lon: 1, speed: 0, ts: "2026-12-19T00:30:00+01:00" },
            ]);

            assert.equal(calls(client)[0][1][1].toString(), "2026-12-18");
        });

        it("stores a missing speed as null", async () => {
            const client = fakeClient();
            await createPositionHistoryModel(() => client).saveMany(TRIP_ID, [{ lat: 45, lon: 1, ts: "2026-12-18T10:00:00Z" }]);

            assert.equal(calls(client)[0][1][5], null);
        });

        it("does nothing for an empty batch", async () => {
            const client = fakeClient();
            await createPositionHistoryModel(() => client).saveMany(TRIP_ID, []);

            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("rejects when one write fails", async () => {
            const client = fakeClient(rows(), new Error("WriteTimeout"));
            const positions = [
                { lat: 45, lon: 1, speed: 0, ts: "2026-12-18T10:00:00Z" },
                { lat: 45, lon: 1, speed: 0, ts: "2026-12-18T10:00:05Z" },
            ];

            await assert.rejects(createPositionHistoryModel(() => client).saveMany(TRIP_ID, positions), /WriteTimeout/);
        });

        it("refuses a malformed trip id, time or batch before any write", async () => {
            const client = fakeClient();
            const model = createPositionHistoryModel(() => client);
            const point = { lat: 45, lon: 1, speed: 0, ts: "2026-12-18T10:00:00Z" };

            await assert.rejects(model.saveMany("42", [point]), /expects a uuid/);
            await assert.rejects(model.saveMany(TRIP_ID, [{ ...point, ts: "yesterday" }]), /time zone/);
            await assert.rejects(model.saveMany(TRIP_ID, [{ ...point, ts: 1_766_000_000_000 }]), /ISO 8601/);
            await assert.rejects(model.saveMany(TRIP_ID, point), /array/);
            await assert.rejects(
                model.saveMany(TRIP_ID, Array(MAX_POSITIONS_PER_BATCH + 1).fill(point)),
                new RegExp(`at most ${MAX_POSITIONS_PER_BATCH}`),
            );
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("refuses a time without zone, which each instance would read in its own time zone", async () => {
            const client = fakeClient();
            const point = { lat: 45, lon: 1, speed: 0, ts: "2026-12-18T23:30:00" };

            await assert.rejects(createPositionHistoryModel(() => client).saveMany(TRIP_ID, [point]), /time zone/);
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("refuses a Date or an extended year: only ISO 8601 strings are accepted", async () => {
            const client = fakeClient();
            const model = createPositionHistoryModel(() => client);
            const point = { lat: 45, lon: 1, speed: 0 };

            await assert.rejects(model.saveMany(TRIP_ID, [{ ...point, ts: new Date("2026-12-18T10:00:00Z") }]), /ISO 8601/);
            await assert.rejects(model.saveMany(TRIP_ID, [{ ...point, ts: "+275760-09-13T00:00:00Z" }]), /ISO 8601/);
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("refuses a missing or out of range coordinate, or a negative speed, before any write", async () => {
            const client = fakeClient();
            const model = createPositionHistoryModel(() => client);
            const ok = { lat: 45, lon: 1, speed: 80, ts: "2026-12-18T10:00:00Z" };

            await assert.rejects(model.saveMany(TRIP_ID, [ok, { ts: ok.ts, lon: 1 }]), /lat must be/);
            await assert.rejects(model.saveMany(TRIP_ID, [{ ...ok, lat: 90.5 }]), /lat must be/);
            await assert.rejects(model.saveMany(TRIP_ID, [{ ...ok, lat: "45" }]), /lat must be/);
            await assert.rejects(model.saveMany(TRIP_ID, [{ ...ok, lon: -180.1 }]), /lon must be/);
            await assert.rejects(model.saveMany(TRIP_ID, [{ ...ok, lon: Number.NaN }]), /lon must be/);
            await assert.rejects(model.saveMany(TRIP_ID, [{ ...ok, speed: -1 }]), /speed must be/);
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("accepts the extreme coordinates and a zero speed", async () => {
            const client = fakeClient();
            await createPositionHistoryModel(() => client).saveMany(TRIP_ID, [
                { lat: -90, lon: -180, speed: 0, ts: "2026-12-18T10:00:00Z" },
                { lat: 90, lon: 180, speed: null, ts: "2026-12-18T10:00:05Z" },
            ]);

            assert.equal(client.execute.mock.callCount(), 2);
        });

        it("accepts a full batch", async () => {
            const client = fakeClient();
            const point = { lat: 45, lon: 1, speed: 0, ts: "2026-12-18T10:00:00Z" };
            await createPositionHistoryModel(() => client).saveMany(TRIP_ID, Array(MAX_POSITIONS_PER_BATCH).fill(point));

            assert.equal(client.execute.mock.callCount(), MAX_POSITIONS_PER_BATCH);
        });
    });

    describe("findRange", () => {
        it("reads one partition at ONE, bounded on ts by from and to included, oldest first", async () => {
            const client = fakeClient(rows(row("2026-12-18T17:42:05Z"), row("2026-12-18T17:42:10Z", 45.84, 1.27, 90)));

            const positions = await createPositionHistoryModel(() => client).findRange(
                TRIP_ID,
                "2026-12-18T17:00:00Z",
                "2026-12-18T18:00:00Z",
            );

            assert.deepEqual(positions, [
                { lat: 45.83, lon: 1.26, speed: 87, ts: "2026-12-18T17:42:05.000Z" },
                { lat: 45.84, lon: 1.27, speed: 90, ts: "2026-12-18T17:42:10.000Z" },
            ]);
            assert.equal(client.execute.mock.callCount(), 1);
            const [query, params, options] = calls(client)[0];
            assert.match(query, /WHERE trip_id = \? AND day = \? AND ts >= \? AND ts <= \? ORDER BY ts ASC$/);
            assert.doesNotMatch(query, /ALLOW FILTERING/);
            assert.ok(params[0].equals(Uuid.fromString(TRIP_ID)));
            assert.ok(params[1].equals(LocalDate.fromString("2026-12-18")));
            assert.deepEqual(params.slice(2), [new Date("2026-12-18T17:00:00Z"), new Date("2026-12-18T18:00:00Z")]);
            assert.deepEqual(options, AT_ONE);
        });

        it("returns an empty list when no point lies in the range", async () => {
            const client = fakeClient(rows());

            const positions = await createPositionHistoryModel(() => client).findRange(
                TRIP_ID,
                "2026-12-18T17:00:00Z",
                "2026-12-18T18:00:00Z",
            );

            assert.deepEqual(positions, []);
            assert.equal(client.execute.mock.callCount(), 1);
        });

        it("queries each UTC day covered, in order, and joins the points oldest first", async () => {
            const client = fakeClient(
                rows(row("2026-12-18T23:59:50Z")),
                rows(row("2026-12-19T00:00:00Z"), row("2026-12-19T00:00:05Z")),
            );

            const positions = await createPositionHistoryModel(() => client).findRange(
                TRIP_ID,
                "2026-12-18T23:00:00Z",
                "2026-12-19T01:00:00Z",
            );

            assert.deepEqual(
                positions.map((p) => p.ts),
                ["2026-12-18T23:59:50.000Z", "2026-12-19T00:00:00.000Z", "2026-12-19T00:00:05.000Z"],
            );
            assert.deepEqual(
                calls(client).map(([, params]) => params[1].toString()),
                ["2026-12-18", "2026-12-19"],
            );
        });

        it("reads a single instant when from equals to", async () => {
            const client = fakeClient(rows(row("2026-12-18T17:42:05Z")));

            const positions = await createPositionHistoryModel(() => client).findRange(
                TRIP_ID,
                "2026-12-18T17:42:05Z",
                "2026-12-18T17:42:05Z",
            );

            assert.equal(positions.length, 1);
            const [, params] = calls(client)[0];
            assert.deepEqual(params.slice(2), [new Date("2026-12-18T17:42:05Z"), new Date("2026-12-18T17:42:05Z")]);
        });

        it("also queries the next day when to is exactly midnight UTC, which belongs to that day", async () => {
            const client = fakeClient();

            await createPositionHistoryModel(() => client).findRange(TRIP_ID, "2026-12-18T23:00:00Z", "2026-12-19T00:00:00Z");

            assert.deepEqual(
                calls(client).map(([, params]) => params[1].toString()),
                ["2026-12-18", "2026-12-19"],
            );
        });

        it("returns an empty list without reading when from is after to", async () => {
            const client = fakeClient();

            const positions = await createPositionHistoryModel(() => client).findRange(
                TRIP_ID,
                "2026-12-18T18:00:00Z",
                "2026-12-18T17:00:00Z",
            );

            assert.deepEqual(positions, []);
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it(`accepts ${MAX_REPLAY_DAYS} days and refuses one more, without reading`, async () => {
            const client = fakeClient();
            const model = createPositionHistoryModel(() => client);

            await model.findRange(TRIP_ID, "2026-12-01T12:00:00Z", "2026-12-07T23:59:59Z");
            assert.equal(client.execute.mock.callCount(), MAX_REPLAY_DAYS);

            await assert.rejects(
                model.findRange(TRIP_ID, "2026-12-01T12:00:00Z", "2026-12-08T00:00:00Z"),
                new RegExp(`at most ${MAX_REPLAY_DAYS} UTC days`),
            );
            assert.equal(client.execute.mock.callCount(), MAX_REPLAY_DAYS);
        });

        it("refuses at once an enormous range, without listing its days nor reading", async () => {
            const client = fakeClient();
            const model = createPositionHistoryModel(() => client);
            const started = process.hrtime.bigint();

            await assert.rejects(
                model.findRange(TRIP_ID, "0001-01-01T00:00:00Z", "9999-12-31T00:00:00Z"),
                /at most 7 UTC days/,
            );
            await assert.rejects(
                model.findRange(TRIP_ID, "1970-01-01T00:00:00Z", "2100-01-01T00:00:00Z"),
                /at most 7 UTC days/,
            );

            assert.ok(process.hrtime.bigint() - started < 50_000_000n, "refused in less than 50 ms");
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("refuses a range shorter than 7 x 24 h that covers 8 UTC days", async () => {
            const client = fakeClient();

            await assert.rejects(
                createPositionHistoryModel(() => client).findRange(TRIP_ID, "2026-12-01T12:00:00Z", "2026-12-08T00:00:00Z"),
                /at most 7 UTC days/,
            );
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("refuses a bound without time zone", async () => {
            const client = fakeClient();

            await assert.rejects(
                createPositionHistoryModel(() => client).findRange(TRIP_ID, "2026-12-18T17:00:00", "2026-12-18T18:00:00Z"),
                /from must be an ISO 8601 date-time with a time zone/,
            );
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("replays a point stored without speed as speed null", async () => {
            const client = fakeClient(rows({ ts: new Date("2026-12-18T17:42:05Z"), lat: 45, lon: 1, speed: null }));

            const [point] = await createPositionHistoryModel(() => client).findRange(
                TRIP_ID,
                "2026-12-18T17:00:00Z",
                "2026-12-18T18:00:00Z",
            );

            assert.deepEqual(point, { lat: 45, lon: 1, speed: null, ts: "2026-12-18T17:42:05.000Z" });
        });

        it("refuses a malformed trip id or time before any read", async () => {
            const client = fakeClient();
            const model = createPositionHistoryModel(() => client);

            await assert.rejects(model.findRange("42", "2026-12-18T17:00:00Z", "2026-12-18T18:00:00Z"), /expects a uuid/);
            await assert.rejects(model.findRange(TRIP_ID, "nope", "2026-12-18T18:00:00Z"), /from must be an ISO 8601/);
            await assert.rejects(model.findRange(TRIP_ID, "2026-12-18T17:00:00Z", undefined), /to must be/);
            assert.equal(client.execute.mock.callCount(), 0);
        });

        it("lets a Cassandra error through", async () => {
            const client = fakeClient(new Error("NoHostAvailableError"));

            await assert.rejects(
                createPositionHistoryModel(() => client).findRange(TRIP_ID, "2026-12-18T17:00:00Z", "2026-12-18T18:00:00Z"),
                /NoHostAvailable/,
            );
        });
    });
});

describe("countReplayDays", () => {
    it("counts the UTC days touched, not the 24 h periods", () => {
        assert.equal(countReplayDays("2026-12-18T17:00:00Z", "2026-12-18T18:00:00Z"), 1);
        assert.equal(countReplayDays("2026-12-18T23:00:00Z", "2026-12-19T00:00:00Z"), 2);
        assert.equal(countReplayDays("2026-12-01T12:00:00Z", "2026-12-07T23:59:59Z"), 7);
        assert.equal(countReplayDays("2026-12-01T12:00:00Z", "2026-12-08T00:00:00Z"), 8);
    });

    it("counts in UTC whatever the offset written in the bounds", () => {
        assert.equal(countReplayDays("2026-12-19T00:30:00+01:00", "2026-12-18T23:45:00Z"), 1);
    });

    it("is 1 for a single instant and 0 when from is after to", () => {
        assert.equal(countReplayDays("2026-12-18T17:42:05Z", "2026-12-18T17:42:05Z"), 1);
        assert.equal(countReplayDays("2026-12-18T18:00:00Z", "2026-12-18T17:00:00Z"), 0);
    });

    it("counts an enormous range without listing it", () => {
        assert.equal(countReplayDays("0001-01-01T00:00:00Z", "9999-12-31T00:00:00Z"), 3_652_059);
    });

    it("refuses a bound that is not an ISO 8601 date-time with a time zone", () => {
        assert.throws(() => countReplayDays("2026-12-18", "2026-12-18T18:00:00Z"), /from must be/);
        assert.throws(() => countReplayDays("2026-12-18T17:00:00Z", "2026-12-18T18:00:00"), /to must be/);
    });
});
