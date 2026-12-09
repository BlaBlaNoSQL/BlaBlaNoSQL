import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { bookingModel, createBookingModel } from "../../models/booking.model.js";

const { consistencies, Uuid } = cassandra.types;

const TRIP = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const DRIVER = "d0000000-0000-4000-8000-000000000001";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOOKING = "b0000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-18T17:30:00.000Z");

/** A driver result: wasApplied() reads the [applied] column, first() the first row. */
function result(rows = [], applied) {
    return {
        first: () => rows[0] ?? null,
        wasApplied: () => applied ?? rows[0]?.["[applied]"] ?? true,
    };
}

function setup(...answers) {
    const execute = mock.fn(async () => answers.shift() ?? result());
    return { execute, model: createBookingModel(() => ({ execute })) };
}

const call = (execute, i = 0) => {
    const [query, params, options] = execute.mock.calls[i].arguments;
    return { query, params: params.map((p) => (p instanceof Uuid ? p.toString() : p)), options };
};

const DEPARTURE = new Date("2026-12-19T23:30:00.000Z"); // 00:30 on 20/12 in Paris
const KEY_COLUMNS = { origin_key: "paris", destination_key: "lyon", departure_time: DEPARTURE };
const KEYS = { originKey: "paris", destinationKey: "lyon", departureTime: DEPARTURE };
const LWT = { prepare: true, consistency: consistencies.localQuorum, serialConsistency: consistencies.serial };
const SERIAL = { prepare: true, consistency: consistencies.serial };
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };

describe("bookingModel", () => {
    describe("findTrip", () => {
        it("reads the keys, seats, status and version of the trip in SERIAL", async () => {
            const row = { driver_id: Uuid.fromString(DRIVER), ...KEY_COLUMNS, seats_left: 3, status: "planned", version: 4 };
            const { execute, model } = setup(result([row]));

            assert.deepEqual(await model.findTrip(TRIP), {
                driverId: DRIVER,
                ...KEYS,
                seatsLeft: 3,
                status: "planned",
                version: 4,
            });
            const { query, params, options } = call(execute);
            assert.match(
                query,
                /^SELECT driver_id, origin_key, destination_key, departure_time, seats_left, status, version FROM trips WHERE trip_id = \?$/,
            );
            assert.deepEqual(params, [TRIP]);
            assert.deepEqual(options, SERIAL);
        });

        it("keeps a missing version as null, and returns null for a missing trip", async () => {
            const row = { driver_id: Uuid.fromString(DRIVER), ...KEY_COLUMNS, seats_left: 3, status: "planned", version: null };
            const { model } = setup(result([row]), result([]));

            assert.equal((await model.findTrip(TRIP)).version, null);
            assert.equal(await model.findTrip(TRIP), null);
        });
    });

    describe("takeSeats and giveBackSeats", () => {
        it("takes the seats and raises the version, under conditions on the values read", async () => {
            const { execute, model } = setup(result([{ "[applied]": true }]));

            assert.deepEqual(await model.takeSeats(TRIP, { seatsLeft: 3, version: 4 }, 2), {
                applied: true,
                seatsLeft: 1,
                version: 5,
                current: null,
            });
            const { query, params, options } = call(execute);
            assert.equal(
                query,
                "UPDATE trips SET seats_left = ?, version = ? WHERE trip_id = ? IF seats_left = ? AND status = 'planned' AND version = ?",
            );
            assert.deepEqual(params, [1, 5, TRIP, 3, 4]);
            assert.deepEqual(options, LWT);
        });

        it("gives the seats back without condition on the status", async () => {
            const { execute, model } = setup(result([{ "[applied]": true }]));

            assert.equal((await model.giveBackSeats(TRIP, { seatsLeft: 1, version: 5 }, 2)).seatsLeft, 3);
            const { query, params } = call(execute);
            assert.equal(
                query,
                "UPDATE trips SET seats_left = ?, version = ? WHERE trip_id = ? IF seats_left = ? AND version = ?",
            );
            assert.doesNotMatch(query, /status/);
            assert.deepEqual(params, [3, 6, TRIP, 1, 5]);
        });

        it("puts a null version in the condition as it is, and writes version 1", async () => {
            const { execute, model } = setup(result([{ "[applied]": true }]));

            assert.equal((await model.takeSeats(TRIP, { seatsLeft: 3, version: null }, 1)).version, 1);
            assert.deepEqual(call(execute).params, [2, 1, TRIP, 3, null]);
        });

        it("returns the current values of a refused transaction", async () => {
            const { model } = setup(result([{ "[applied]": false, seats_left: 2, status: "planned", version: 7 }]));

            const refused = await model.takeSeats(TRIP, { seatsLeft: 3, version: 4 }, 1);
            assert.equal(refused.applied, false);
            assert.deepEqual(refused.current, { seatsLeft: 2, status: "planned", version: 7 });
        });

        it("reads a missing trip on seats_left, not on version", async () => {
            const { model } = setup(
                result([{ "[applied]": false }]),
                result([{ "[applied]": false, seats_left: 2, version: null }]),
            );

            assert.equal((await model.giveBackSeats(TRIP, { seatsLeft: 1, version: 1 }, 1)).current, null);
            // giveBackSeats has no condition on status: Cassandra does not send it back
            assert.deepEqual((await model.giveBackSeats(TRIP, { seatsLeft: 1, version: 1 }, 1)).current, {
                seatsLeft: 2,
                status: undefined,
                version: null,
            });
        });
    });

    describe("rows of bookings_by_trip", () => {
        const claim = {
            tripId: TRIP,
            userId: ALICE,
            bookingId: BOOKING,
            firstName: "Alice",
            lastName: "Martin",
            seats: 2,
            createdAt: NOW,
        };

        it("claims the row of the passenger, pending, once", async () => {
            const { execute, model } = setup(result([{ "[applied]": true }]));

            assert.deepEqual(await model.claimSeatRow(claim), { applied: true, row: null });
            const { query, params, options } = call(execute);
            assert.match(query, /^INSERT INTO bookings_by_trip .*'pending'.* IF NOT EXISTS$/);
            assert.deepEqual(params, [TRIP, ALICE, BOOKING, "Alice", "Martin", 2, NOW]);
            assert.deepEqual(options, LWT);
        });

        it("returns the row already there when the claim is refused", async () => {
            const existing = { "[applied]": false, status: "cancelled", booking_id: Uuid.fromString(BOOKING) };
            const { model } = setup(result([existing]));

            assert.deepEqual(await model.claimSeatRow(claim), {
                applied: false,
                row: { status: "cancelled", bookingId: BOOKING },
            });
        });

        it("takes back a cancelled row only", async () => {
            const { execute, model } = setup(result([{ "[applied]": false }]));

            assert.equal(await model.reclaimSeatRow(claim), false);
            const { query, params } = call(execute);
            assert.match(query, /SET status = 'pending', booking_id = \?.* IF status = 'cancelled'$/);
            assert.deepEqual(params, [BOOKING, 2, "Alice", "Martin", NOW, TRIP, ALICE]);
        });

        it("moves a row between statuses for this booking only", async () => {
            const { execute, model } = setup(
                result([{ "[applied]": true }]),
                result([{ "[applied]": false, status: "confirmed", booking_id: Uuid.fromString(BOOKING) }]),
                result([{ "[applied]": false }]),
            );
            const key = { tripId: TRIP, userId: ALICE, bookingId: BOOKING };

            assert.deepEqual(await model.setSeatRowStatus(key, "pending", "confirmed"), { applied: true, row: null });
            assert.deepEqual(await model.setSeatRowStatus(key, "pending", "cancelled"), {
                applied: false,
                row: { status: "confirmed", bookingId: BOOKING },
            });
            assert.deepEqual(await model.setSeatRowStatus(key, "confirmed", "cancelled"), { applied: false, row: null });
            const { query, params, options } = call(execute);
            assert.equal(
                query,
                "UPDATE bookings_by_trip SET status = ? WHERE trip_id = ? AND user_id = ? IF status = ? AND booking_id = ?",
            );
            assert.deepEqual(params, ["confirmed", TRIP, ALICE, "pending", BOOKING]);
            assert.deepEqual(options, LWT);
        });

        it("reads the row in SERIAL to settle a doubt", async () => {
            const { execute, model } = setup(result([{ status: "pending", booking_id: Uuid.fromString(BOOKING) }]), result([]));

            assert.deepEqual(await model.findSeatRow(TRIP, ALICE), { status: "pending", bookingId: BOOKING });
            assert.equal(await model.findSeatRow(TRIP, ALICE), null);
            assert.deepEqual(call(execute).options, SERIAL);
        });
    });

    describe("bookings and bookings_by_user", () => {
        const booking = { bookingId: BOOKING, tripId: TRIP, userId: ALICE, seats: 2, createdAt: NOW };
        const row = {
            booking_id: Uuid.fromString(BOOKING),
            trip_id: Uuid.fromString(TRIP),
            user_id: Uuid.fromString(ALICE),
            seats: 2,
            status: "confirmed",
            created_at: NOW,
        };

        it("writes the booking, confirmed, as a lightweight transaction", async () => {
            const { execute, model } = setup(result([{ "[applied]": true }]));

            assert.equal(await model.insertBooking(booking), true);
            const { query, params, options } = call(execute);
            assert.match(query, /^INSERT INTO bookings \(.*\) VALUES \(.*'confirmed'.*\) IF NOT EXISTS$/);
            assert.deepEqual(params, [BOOKING, TRIP, ALICE, 2, NOW]);
            assert.deepEqual(options, LWT);
        });

        it("reads a booking at LOCAL_QUORUM, or in SERIAL when asked", async () => {
            const { execute, model } = setup(result([row]), result([row]), result([]));

            assert.deepEqual(await model.findBooking(BOOKING), { ...booking, status: "confirmed" });
            await model.findBooking(BOOKING, { serial: true });
            assert.equal(await model.findBooking(BOOKING), null);
            assert.deepEqual(call(execute, 0).options, QUORUM);
            assert.deepEqual(call(execute, 1).options, SERIAL);
        });

        it("cancels a confirmed booking only", async () => {
            const { execute, model } = setup(result([{ "[applied]": false, status: "cancelled" }]));

            assert.equal(await model.cancelBooking(BOOKING), false);
            assert.equal(
                call(execute).query,
                "UPDATE bookings SET status = 'cancelled' WHERE booking_id = ? IF status = 'confirmed'",
            );
        });

        it("writes the list of the passenger with a plain write", async () => {
            const { execute, model } = setup();

            await model.writeUserBooking({ ...booking, status: "cancelled" });
            const { query, params, options } = call(execute);
            assert.match(query, /^INSERT INTO bookings_by_user /);
            assert.doesNotMatch(query, /IF/);
            assert.deepEqual(params, [ALICE, NOW, BOOKING, TRIP, 2, "cancelled"]);
            assert.deepEqual(options, QUORUM);
        });
    });

    it("refuses an id that is not a uuid before sending anything", async () => {
        const { execute, model } = setup();

        await assert.rejects(model.findTrip("42"), /tripId to be a uuid/);
        await assert.rejects(model.findBooking(undefined), /bookingId to be a uuid/);
        await assert.rejects(model.setSeatRowStatus({ tripId: TRIP, userId: "x", bookingId: BOOKING }, "a", "b"), /userId/);
        assert.equal(execute.mock.callCount(), 0);
    });

    it("lets a Cassandra error through", async () => {
        const down = new cassandra.errors.NoHostAvailableError({});
        const execute = mock.fn(async () => Promise.reject(down));

        await assert.rejects(createBookingModel(() => ({ execute })).cancelBooking(BOOKING), (err) => err === down);
    });

    it("refuses a number of seats that is not an integer ≥ 1 before sending anything", async () => {
        const { execute, model } = setup();
        const claim = { tripId: TRIP, userId: ALICE, bookingId: BOOKING, firstName: "A", lastName: "M", createdAt: NOW };

        for (const seats of [0, -2, 1.5, "2", undefined]) {
            await assert.rejects(model.takeSeats(TRIP, { seatsLeft: 3, version: 1 }, seats), /seats to be an integer/);
            await assert.rejects(model.giveBackSeats(TRIP, { seatsLeft: 3, version: 1 }, seats), /seats/);
            await assert.rejects(model.claimSeatRow({ ...claim, seats }), /seats/);
            await assert.rejects(model.reclaimSeatRow({ ...claim, seats }), /seats/);
            await assert.rejects(model.insertBooking({ ...claim, seats }), /seats/);
        }
        assert.equal(execute.mock.callCount(), 0);
    });

    it("exports a model bound to the shared client", () => {
        assert.equal(typeof bookingModel.takeSeats, "function");
    });
});

describe("bookingModel: copies and Q15", () => {
    it("updates seats_left in both copies, on the Paris day of the departure", async () => {
        const { execute, model } = setup();
        await model.updateSeatsCopies(TRIP, { driverId: DRIVER, ...KEYS }, 2);

        assert.equal(execute.mock.callCount(), 2);
        const driver = call(execute, 0);
        assert.match(
            driver.query,
            /^UPDATE trips_by_driver SET seats_left = \? WHERE driver_id = \? AND departure_time = \? AND trip_id = \?$/,
        );
        assert.deepEqual(driver.params, [2, DRIVER, DEPARTURE, TRIP]);
        assert.deepEqual(driver.options, QUORUM);
        const route = call(execute, 1);
        assert.match(
            route.query,
            /^UPDATE trips_by_route_date SET seats_left = \? WHERE origin_key = \? AND destination_key = \? AND day = \?/,
        );
        assert.equal(route.params[3].toString(), "2026-12-20");
        assert.deepEqual([route.params[0], route.params[1], route.params[2], route.params[5]], [2, "paris", "lyon", TRIP]);
    });

    it("lists the bookings of a user one page at a time", async () => {
        const created = new Date("2026-12-09T14:00:00.000Z");
        const row = {
            booking_id: Uuid.fromString(BOOKING),
            trip_id: Uuid.fromString(TRIP),
            seats: 2,
            status: "confirmed",
            created_at: created,
        };
        const { execute, model } = setup({ ...result([row]), rows: [row], pageState: "00ff" }, { ...result([]), rows: [] });

        assert.deepEqual(await model.findByUser(ALICE, { limit: 5, cursor: "00aa" }), {
            items: [{ id: BOOKING, tripId: TRIP, seats: 2, status: "confirmed", createdAt: created }],
            nextCursor: "00ff",
        });
        assert.deepEqual(call(execute).options, { ...QUORUM, fetchSize: 5, pageState: "00aa" });
        assert.deepEqual(await model.findByUser(ALICE), { items: [], nextCursor: null });
        assert.deepEqual(call(execute, 1).options, { ...QUORUM, fetchSize: 20 });
    });

    it("reads the details of a booked trip, null once it is deleted", async () => {
        const row = {
            trip_id: Uuid.fromString(TRIP),
            driver_id: Uuid.fromString(DRIVER),
            origin_city: "Paris",
            origin_lat: 48.85,
            origin_lon: 2.35,
            destination_city: "Lyon",
            destination_lat: 45.76,
            destination_lon: 4.83,
            departure_time: DEPARTURE,
            price: { toString: () => "12.50" },
            seats_total: 3,
            seats_left: 1,
            status: "planned",
            pets: false,
            smoking: false,
            luggage: true,
        };
        const { model } = setup(result([row]), result([]));

        const trip = await model.findTripDetailsById(TRIP);
        assert.deepEqual(
            [trip.id, trip.price, trip.departureTime, trip.origin.city],
            [TRIP, 12.5, DEPARTURE.toISOString(), "Paris"],
        );
        assert.equal(await model.findTripDetailsById(TRIP), null);
    });

    it("refuses ids that are not uuids before sending anything", async () => {
        const { execute, model } = setup();
        await assert.rejects(model.findByUser("nope"), /userId to be a uuid/);
        await assert.rejects(model.findTripDetailsById("nope"), /tripId to be a uuid/);
        await assert.rejects(model.updateSeatsCopies(TRIP, { driverId: "nope", ...KEYS }, 1), /driverId/);
        assert.equal(execute.mock.callCount(), 0);
    });
});
