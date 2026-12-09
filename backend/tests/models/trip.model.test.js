import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { createTripModel } from "../../models/trip.model.js";
import { INSERT_TRIP, TRIP_COLUMNS } from "../../models/tripStatements.js";

const { consistencies, BigDecimal, LocalDate, Uuid } = cassandra.types;

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const DRIVER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const TRIP = {
    id: TRIP_ID,
    driverId: DRIVER_ID,
    origin: { city: "Limoges", lat: 45.83, lon: 1.26 },
    destination: { city: "Saint-Étienne", lat: 45.44, lon: 4.39 },
    departureTime: "2026-12-17T23:30:00.000Z",
    price: 18.5,
    seatsTotal: 3,
    seatsLeft: 3,
    status: "planned",
    options: { pets: true, smoking: null, luggage: "small" },
    createdAt: "2026-12-09T10:00:00.000Z",
};
const KEYS = { originKey: "limoges", destinationKey: "saint-etienne", day: "2026-12-18" };

const ROW = {
    trip_id: Uuid.fromString(TRIP_ID),
    driver_id: Uuid.fromString(DRIVER_ID),
    origin_city: "Limoges",
    origin_lat: 45.83,
    origin_lon: 1.26,
    destination_city: "Saint-Étienne",
    destination_lat: 45.44,
    destination_lon: 4.39,
    departure_time: new Date(TRIP.departureTime),
    price: BigDecimal.fromString("18.5"),
    seats_total: 3,
    seats_left: 3,
    status: "planned",
    pets: true,
    smoking: null,
    luggage: "small",
    created_at: new Date(TRIP.createdAt),
};

function fakeClient(rows = []) {
    return {
        batch: mock.fn(async () => {}),
        execute: mock.fn(async () => ({ rows, first: () => rows[0] ?? null })),
    };
}

describe("tripModel", () => {
    describe("insert", () => {
        it("writes the three tables in one logged BATCH at LOCAL_QUORUM", async () => {
            const client = fakeClient();
            await createTripModel(() => client).insert(TRIP, KEYS);

            const [queries, options] = client.batch.mock.calls[0].arguments;
            assert.deepEqual(
                queries.map((q) => q.query.match(/INSERT INTO (\w+)/)[1]),
                ["trips", "trips_by_route_date", "trips_by_driver"],
            );
            assert.equal(options.logged, true);
            assert.equal(options.prepare, true);
            assert.equal(options.consistency, consistencies.localQuorum);
        });

        it("sends uuid, decimal and date types, and the Paris day to trips_by_route_date", async () => {
            const client = fakeClient();
            await createTripModel(() => client).insert(TRIP, KEYS);

            const [trips, byRoute] = client.batch.mock.calls[0].arguments[0];
            assert.ok(trips.params[0] instanceof Uuid);
            assert.equal(trips.params[3], "limoges");
            assert.ok(trips.params[11] instanceof BigDecimal);
            assert.equal(trips.params[11].toString(), "18.5");
            assert.deepEqual(byRoute.params.slice(0, 3), ["limoges", "saint-etienne", LocalDate.fromString("2026-12-18")]);
        });
        it("publishes with the shared statements, without condition, and trips.version at 1 (issue #94)", async () => {
            const client = fakeClient();
            await createTripModel(() => client).insert(TRIP, KEYS);

            const [trips] = client.batch.mock.calls[0].arguments[0];
            assert.equal(trips.query, INSERT_TRIP);
            assert.doesNotMatch(trips.query, /IF NOT EXISTS/);
            assert.equal(trips.params.length, TRIP_COLUMNS.length);
            assert.equal(trips.params[TRIP_COLUMNS.indexOf("version")], 1);
            assert.equal(trips.params[TRIP_COLUMNS.indexOf("smoking")], null);
        });
    });

    describe("findById", () => {
        it("reads trips at LOCAL_QUORUM and returns the API shape", async () => {
            const client = fakeClient([ROW]);
            const trip = await createTripModel(() => client).findById(TRIP_ID);

            assert.deepEqual(trip, TRIP);
            const [, params, options] = client.execute.mock.calls[0].arguments;
            assert.equal(params[0].toString(), TRIP_ID);
            assert.equal(options.consistency, consistencies.localQuorum);
        });

        it("returns null for an unknown trip", async () => {
            assert.equal(await createTripModel(() => fakeClient()).findById(TRIP_ID), null);
        });
    });

    describe("findByRouteAndDay", () => {
        it("reads one partition at LOCAL_ONE with a limit and returns the search items", async () => {
            const client = fakeClient([ROW]);
            const items = await createTripModel(() => client).findByRouteAndDay(KEYS, 200);

            assert.deepEqual(items, [
                {
                    id: TRIP_ID,
                    origin: { city: "Limoges" },
                    destination: { city: "Saint-Étienne" },
                    departureTime: TRIP.departureTime,
                    price: 18.5,
                    seatsLeft: 3,
                    driver: { id: DRIVER_ID },
                },
            ]);
            const [, params, options] = client.execute.mock.calls[0].arguments;
            assert.deepEqual(params, ["limoges", "saint-etienne", LocalDate.fromString("2026-12-18"), 200]);
            assert.equal(options.consistency, consistencies.localOne);
        });

        it("returns an empty list when nothing matches", async () => {
            assert.deepEqual(await createTripModel(() => fakeClient()).findByRouteAndDay(KEYS, 200), []);
        });
    });

    it("lets a Cassandra error through for the service to handle", async () => {
        const client = { execute: async () => Promise.reject(new Error("boom")) };
        await assert.rejects(createTripModel(() => client).findById(TRIP_ID), /boom/);
    });
});
