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

    it("skips a partial row of the copy, which has no price (findByRouteAndDay)", async () => {
        const partial = { ...ROW, price: null, origin_city: null, driver_id: null };
        const items = await createTripModel(() => fakeClient([partial, ROW])).findByRouteAndDay(KEYS, 200);
        assert.equal(items.length, 1);
    });

    describe("findByDriver", () => {
        const page = (rows, pageState) => ({ execute: mock.fn(async () => ({ rows, pageState })) });

        it("reads one page of the partition of the driver at LOCAL_QUORUM, with the fields of the contract", async () => {
            const client = page([ROW], "00ab");
            const result = await createTripModel(() => client).findByDriver(DRIVER_ID.toUpperCase(), {
                limit: 5,
                cursor: "00cd",
            });

            assert.deepEqual(result, {
                items: [
                    {
                        id: TRIP_ID,
                        originCity: "Limoges",
                        destinationCity: "Saint-Étienne",
                        departureTime: TRIP.departureTime,
                        price: 18.5,
                        seatsTotal: 3,
                        seatsLeft: 3,
                        status: "planned",
                    },
                ],
                nextCursor: "00ab",
            });
            const [query, params, options] = client.execute.mock.calls[0].arguments;
            assert.match(query, /FROM trips_by_driver WHERE driver_id = \?$/);
            assert.equal(params[0].toString(), DRIVER_ID);
            assert.deepEqual(options, {
                prepare: true,
                consistency: consistencies.localQuorum,
                fetchSize: 5,
                pageState: "00cd",
            });
        });

        it("skips a partial row (no price) and keeps the cursor, even when nothing else is on the page", async () => {
            const partial = { trip_id: ROW.trip_id, departure_time: ROW.departure_time, seats_left: 2, price: null };
            const model = createTripModel(() => page([partial], "00ab"));
            assert.deepEqual(await model.findByDriver(DRIVER_ID), { items: [], nextCursor: "00ab" });
        });

        it("ends the list on an empty page, and when Cassandra gives no page state", async () => {
            const model = (rows, state) => createTripModel(() => page(rows, state));
            assert.equal((await model([], "00ab").findByDriver(DRIVER_ID)).nextCursor, null);
            assert.equal((await model([ROW], undefined).findByDriver(DRIVER_ID)).nextCursor, null);
        });
    });

    describe("Q8", () => {
        const STORED = { trip: TRIP, originKey: "limoges", destinationKey: "saint-etienne", version: 4 };
        const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };
        const DEPARTURE = new Date(TRIP.departureTime);
        const plain = (params) => params.map((p) => (p instanceof Uuid || p instanceof BigDecimal ? p.toString() : p));

        /** Client whose transaction answers `row` ([applied] and, when refused, the columns of the condition). */
        const answering = (row) => ({
            execute: mock.fn(async () => ({ first: () => row, wasApplied: () => row["[applied]"] })),
        });
        const sent = (client) => {
            const [query, params, options] = client.execute.mock.calls[0].arguments;
            return { query, params: plain(params), options };
        };

        it("findStored reads in SERIAL and gives the keys and the version, null when the row has none", async () => {
            const row = { ...ROW, origin_key: "limoges", destination_key: "saint-etienne", version: 4 };
            const client = fakeClient([row]);
            assert.deepEqual(await createTripModel(() => client).findStored(TRIP_ID), STORED);
            assert.deepEqual(client.execute.mock.calls[0].arguments[2], { prepare: true, consistency: consistencies.serial });

            const old = await createTripModel(() => fakeClient([{ ...row, version: null }])).findStored(TRIP_ID);
            assert.equal(old.version, null);
            assert.equal(await createTripModel(() => fakeClient()).findStored(TRIP_ID), null);
        });

        it("update writes the fields given under conditions on the version and the keys read", async () => {
            const client = answering({ "[applied]": true });
            const next = { ...STORED, trip: { ...TRIP, price: 12.35 }, version: 5 };

            assert.equal(await createTripModel(() => client).update(STORED, next, ["price"]), "applied");
            const { query, params, options } = sent(client);
            assert.equal(
                query,
                "UPDATE trips SET price = ?, version = ? WHERE trip_id = ? " +
                    "IF version = ? AND origin_key = ? AND destination_key = ? AND departure_time = ?",
            );
            assert.deepEqual(params, ["12.35", 5, TRIP_ID, 4, "limoges", "saint-etienne", DEPARTURE]);
            assert.deepEqual(options, LWT);
        });

        it("update moves both seat columns, under conditions on both values read", async () => {
            const client = answering({ "[applied]": true });
            const next = { ...STORED, trip: { ...TRIP, seatsTotal: 5, seatsLeft: 4 }, version: 5 };
            const read = { ...STORED, trip: { ...TRIP, seatsLeft: 2 } };

            await createTripModel(() => client).update(read, next, ["seatsTotal"]);
            const { query, params } = sent(client);
            assert.match(query, /^UPDATE trips SET seats_total = \?, seats_left = \?, version = \? /);
            assert.match(query, / AND departure_time = \? AND seats_left = \? AND seats_total = \?$/);
            assert.deepEqual(params.slice(0, 3), [5, 4, 5]);
            assert.deepEqual(params.slice(-2), [2, 3]);
        });

        it("update writes the new keys, but puts the old ones in the condition", async () => {
            const client = answering({ "[applied]": true });
            const origin = { city: "Brive", lat: 45.15, lon: 1.53 };
            const next = { ...STORED, trip: { ...TRIP, origin }, originKey: "brive", version: 5 };

            await createTripModel(() => client).update(STORED, next, ["origin"]);
            assert.deepEqual(sent(client).params, [
                ...["Brive", "brive", 45.15, 1.53, 5, TRIP_ID],
                ...[4, "limoges", "saint-etienne", DEPARTURE],
            ]);
        });

        it("puts null in the condition for a row without version, never 0", async () => {
            const read = { ...STORED, version: null };
            const updating = answering({ "[applied]": true });
            await createTripModel(() => updating).update(read, { ...STORED, version: 1 }, ["status"]);
            assert.deepEqual(sent(updating).params.slice(0, 4), ["planned", 1, TRIP_ID, null]);

            const removing = answering({ "[applied]": true });
            await createTripModel(() => removing).remove(read);
            assert.deepEqual(sent(removing).params.slice(0, 2), [TRIP_ID, null]);
        });

        it("remove deletes under the same conditions", async () => {
            const client = answering({ "[applied]": true });
            assert.equal(await createTripModel(() => client).remove(STORED), "applied");
            const { query, params, options } = sent(client);
            assert.equal(
                query,
                "DELETE FROM trips WHERE trip_id = ? " +
                    "IF version = ? AND origin_key = ? AND destination_key = ? AND departure_time = ?",
            );
            assert.deepEqual(params, [TRIP_ID, 4, "limoges", "saint-etienne", DEPARTURE]);
            assert.deepEqual(options, LWT);
        });

        it("tells a refusal from a missing row, never on the version alone", async () => {
            const refused = { "[applied]": false, version: null, origin_key: "limoges", destination_key: "x" };
            assert.equal(await createTripModel(() => answering(refused)).remove(STORED), "refused");
            assert.equal(await createTripModel(() => answering({ "[applied]": false })).remove(STORED), "gone");
            assert.equal(await createTripModel(() => answering({ "[applied]": false })).update(STORED, STORED, []), "gone");
        });

        describe("replaceCopies", () => {
            const statements = async (reads, after) => {
                const client = fakeClient();
                await createTripModel(() => client).replaceCopies(reads, after);
                const [queries, options] = client.batch.mock.calls[0].arguments;
                assert.deepEqual(options, {
                    prepare: true,
                    consistency: consistencies.localQuorum,
                    logged: true,
                    isIdempotent: true,
                });
                for (const { query } of queries) assert.doesNotMatch(query, /(INTO|FROM|UPDATE) trips /);
                return queries.map(({ query, params }) => [
                    query
                        .match(/^(\w+) \w+ (\w+)/)
                        .slice(1)
                        .join(" "),
                    plain(params),
                ]);
            };
            const names = (list) => list.map(([name]) => name);

            it("only writes the copies when no key changed: a DELETE of the same row would win", async () => {
                const after = { ...STORED, trip: { ...TRIP, price: 10 }, version: 5 };
                assert.deepEqual(names(await statements([STORED], after)), [
                    "INSERT trips_by_route_date",
                    "INSERT trips_by_driver",
                ]);
            });

            it("removes the old route row only when a city changes", async () => {
                const after = { ...STORED, originKey: "brive", version: 5 };
                const list = await statements([STORED], after);
                assert.deepEqual(names(list), [
                    "DELETE trips_by_route_date",
                    "INSERT trips_by_route_date",
                    "INSERT trips_by_driver",
                ]);
                const day = LocalDate.fromString("2026-12-18");
                assert.deepEqual(list[0][1], ["limoges", "saint-etienne", day, DEPARTURE, TRIP_ID]);
                assert.equal(list[1][1][0], "brive");
            });

            it("removes both old rows when the departure changes, and writes the new Paris day", async () => {
                const after = { ...STORED, trip: { ...TRIP, departureTime: "2026-12-20T08:00:00.000Z" }, version: 5 };
                const list = await statements([STORED], after);
                assert.deepEqual(names(list), [
                    "DELETE trips_by_route_date",
                    "DELETE trips_by_driver",
                    "INSERT trips_by_route_date",
                    "INSERT trips_by_driver",
                ]);
                assert.deepEqual(list[1][1], [DRIVER_ID, DEPARTURE, TRIP_ID]);
                assert.deepEqual(list[2][1][2], LocalDate.fromString("2026-12-20"));
            });

            it("removes each key read once when the trip is deleted", async () => {
                const moved = { ...STORED, originKey: "brive", version: 5 };
                assert.deepEqual(names(await statements([STORED, STORED, moved], null)), [
                    "DELETE trips_by_route_date",
                    "DELETE trips_by_driver",
                    "DELETE trips_by_route_date",
                ]);
            });
        });
    });

    it("lets a Cassandra error through for the service to handle", async () => {
        const client = { execute: async () => Promise.reject(new Error("boom")) };
        await assert.rejects(createTripModel(() => client).findById(TRIP_ID), /boom/);
    });
});
