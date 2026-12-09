import { describe, it } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { createBookingModel } from "../../models/booking.model.js";
import { AppError } from "../../utils/AppError.js";

const { consistencies } = cassandra.types;

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const DRIVER_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const BOOKING_ID = "44444444-4444-4444-8444-444444444444";

describe("bookingModel", () => {
    it("findTripForBooking reads version with a prepared LOCAL_QUORUM query and maps null version", async () => {
        const calls = [];
        const departureTime = new Date("2026-12-18T17:30:00Z");
        const fakeCassandra = {
            async execute(query, params, options) {
                calls.push({ query, params, options });
                return {
                    first: () => ({
                        trip_id: { toString: () => TRIP_ID },
                        driver_id: { toString: () => DRIVER_ID },
                        origin_key: "limoges",
                        destination_key: "bordeaux",
                        departure_time: departureTime,
                        seats_left: 3,
                        status: "planned",
                        version: null,
                    }),
                };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        const trip = await model.findTripForBooking(TRIP_ID);

        assert.equal(calls.length, 1);
        assert.match(calls[0].query, /version FROM trips/);
        assert.equal(calls[0].options.prepare, true);
        assert.equal(calls[0].options.consistency, consistencies.localQuorum);
        assert.deepEqual(trip, {
            tripId: TRIP_ID,
            driverId: DRIVER_ID,
            originKey: "limoges",
            destinationKey: "bordeaux",
            departureTime,
            seatsLeft: 3,
            status: "planned",
            version: null,
        });
    });

    it("claimPassengerSlot inserts with IF NOT EXISTS and SERIAL consistency", async () => {
        const calls = [];
        const fakeCassandra = {
            async execute(query, params, options) {
                calls.push({ query, params, options });
                return { wasApplied: () => true, first: () => null };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        const claimed = await model.claimPassengerSlot({
            tripId: TRIP_ID,
            userId: USER_ID,
            bookingId: BOOKING_ID,
            firstName: "Alice",
            lastName: "Martin",
            seats: 2,
            createdAt: new Date("2026-12-09T12:00:00Z"),
        });

        assert.equal(claimed, true);
        assert.equal(calls.length, 1);
        assert.match(calls[0].query, /INSERT INTO bookings_by_trip.*IF NOT EXISTS/);
        assert.equal(calls[0].options.serialConsistency, consistencies.serial);
    });

    it("claimPassengerSlot reclaims a previously cancelled row and rejects an already confirmed row", async () => {
        let step = 0;
        const fakeCassandra = {
            async execute() {
                step += 1;
                if (step === 1) return { wasApplied: () => false, first: () => ({ status: "cancelled" }) };
                if (step === 2) return { wasApplied: () => true };
                return { wasApplied: () => false, first: () => ({ status: "confirmed" }) };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        const payload = {
            tripId: TRIP_ID,
            userId: USER_ID,
            bookingId: BOOKING_ID,
            firstName: "Alice",
            lastName: "Martin",
            seats: 1,
            createdAt: new Date("2026-12-09T12:00:00Z"),
        };

        assert.equal(await model.claimPassengerSlot(payload), true);
        assert.equal(await model.claimPassengerSlot(payload), false);
    });

    it("decrementTripSeats updates seats_left and version, handling null version on demo trips", async () => {
        const calls = [];
        const fakeCassandra = {
            async execute(query, params, options) {
                calls.push({ query, params, options });
                if (calls.length === 1) return { wasApplied: () => true };
                return {
                    wasApplied: () => false,
                    first: () => ({ seats_left: 2, status: "planned", version: 4 }),
                };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );

        const first = await model.decrementTripSeats({
            tripId: TRIP_ID,
            expectedSeatsLeft: 3,
            expectedVersion: null,
            seats: 2,
        });
        assert.deepEqual(first, { applied: true, seatsLeft: 1, version: 1 });
        assert.equal(calls[0].params[0], 1); // newSeatsLeft
        assert.equal(calls[0].params[1], 1); // newVersion (null + 1)
        assert.equal(calls[0].params[4], null); // IF version = null

        const second = await model.decrementTripSeats({
            tripId: TRIP_ID,
            expectedSeatsLeft: 3,
            expectedVersion: 3,
            seats: 1,
        });
        assert.deepEqual(second, {
            applied: false,
            exists: true,
            currentSeatsLeft: 2,
            currentStatus: "planned",
            currentVersion: 4,
        });
    });

    it("restoreTripSeats conditions on seats_left and version without status", async () => {
        const calls = [];
        const fakeCassandra = {
            async execute(query, params, options) {
                calls.push({ query, params, options });
                return { wasApplied: () => true };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        const restored = await model.restoreTripSeats({
            tripId: TRIP_ID,
            expectedSeatsLeft: 1,
            expectedVersion: 2,
            seats: 2,
        });

        assert.deepEqual(restored, { applied: true, seatsLeft: 3, version: 3 });
        assert.match(calls[0].query, /IF seats_left = \? AND version = \?$/);
        assert.doesNotMatch(calls[0].query, /status/);
    });

    it("insertBooking uses IF NOT EXISTS, settles timeout via SERIAL read, and throws 503 after 3 timeouts", async () => {
        const createdAt = new Date("2026-12-09T12:00:00Z");
        let calls = 0;
        const fakeCassandra = {
            async execute(query, params, options) {
                calls += 1;
                if (calls === 1) throw new cassandra.errors.OperationTimedOutError("timeout");
                assert.equal(options.consistency, consistencies.serial);
                return { first: () => ({ status: "confirmed", created_at: createdAt }) };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        const row = await model.insertBooking({ bookingId: BOOKING_ID, tripId: TRIP_ID, userId: USER_ID, seats: 1, createdAt });
        assert.deepEqual(row, { status: "confirmed", createdAt });

        let timeoutCount = 0;
        const alwaysTimeout = {
            async execute(query) {
                if (query.startsWith("INSERT")) {
                    timeoutCount += 1;
                    throw new cassandra.errors.OperationTimedOutError("timeout");
                }
                return { first: () => null };
            },
        };
        const failingModel = createBookingModel(
            () => alwaysTimeout,
            () => undefined,
        );
        await assert.rejects(
            () => failingModel.insertBooking({ bookingId: BOOKING_ID, tripId: TRIP_ID, userId: USER_ID, seats: 1, createdAt }),
            (err) => err instanceof AppError && err.status === 503,
        );
        assert.equal(timeoutCount, 3);
    });

    it("confirmPassengerSlot and releasePassengerSlot include AND booking_id = ?", async () => {
        const queries = [];
        const fakeCassandra = {
            async execute(query) {
                queries.push(query);
                return { wasApplied: () => true };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        assert.equal(await model.confirmPassengerSlot({ tripId: TRIP_ID, userId: USER_ID, bookingId: BOOKING_ID }), true);
        assert.deepEqual(await model.releasePassengerSlot({ tripId: TRIP_ID, userId: USER_ID, bookingId: BOOKING_ID }), {
            outcome: "released",
        });

        assert.match(queries[0], /IF status = 'pending' AND booking_id = \?/);
        assert.match(queries[1], /IF status = 'pending' AND booking_id = \?/);
    });

    it("releasePassengerSlot detects already_confirmed without undoing", async () => {
        const fakeCassandra = {
            async execute() {
                return {
                    wasApplied: () => false,
                    first: () => ({ booking_id: { toString: () => BOOKING_ID }, status: "confirmed" }),
                };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        assert.deepEqual(await model.releasePassengerSlot({ tripId: TRIP_ID, userId: USER_ID, bookingId: BOOKING_ID }), {
            outcome: "already_confirmed",
        });
    });

    it("publishBookingCreated and publishBookingCancelled include version on events:trips", async () => {
        const xAddCalls = [];
        const fakeRedis = {
            async xAdd(stream, id, message, options) {
                xAddCalls.push({ stream, id, message, options });
            },
        };

        const model = createBookingModel(
            () => undefined,
            () => fakeRedis,
        );
        const occurredAt = new Date("2026-12-09T12:00:00.000Z");
        await model.publishBookingCreated({ bookingId: BOOKING_ID, tripId: TRIP_ID, seatsLeft: 1, version: 2, occurredAt });
        await model.publishBookingCancelled({ bookingId: BOOKING_ID, tripId: TRIP_ID, seatsLeft: 3, version: 3, occurredAt });

        assert.equal(xAddCalls.length, 2);
        assert.deepEqual(JSON.parse(xAddCalls[0].message.data), {
            type: "booking.created",
            id: BOOKING_ID,
            occurredAt: occurredAt.toISOString(),
            payload: { tripId: TRIP_ID, seatsLeft: 1, version: 2 },
        });
        assert.deepEqual(JSON.parse(xAddCalls[1].message.data), {
            type: "booking.cancelled",
            id: BOOKING_ID,
            occurredAt: occurredAt.toISOString(),
            payload: { tripId: TRIP_ID, seatsLeft: 3, version: 3 },
        });
    });

    it("findByUser queries bookings_by_user with LOCAL_QUORUM, fetchSize and pageState", async () => {
        const calls = [];
        const createdAt = new Date("2026-12-09T14:00:00.000Z");
        const fakeCassandra = {
            async execute(query, params, options) {
                calls.push({ query, params, options });
                return {
                    rows: [
                        {
                            booking_id: { toString: () => BOOKING_ID },
                            trip_id: { toString: () => TRIP_ID },
                            seats: 2,
                            status: "confirmed",
                            created_at: createdAt,
                        },
                    ],
                    pageState: "0001ab",
                };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        const page = await model.findByUser(USER_ID, { limit: 10, cursor: "0001aa" });

        assert.equal(calls.length, 1);
        assert.match(calls[0].query, /FROM bookings_by_user WHERE user_id = \?/);
        assert.equal(calls[0].options.prepare, true);
        assert.equal(calls[0].options.consistency, consistencies.localQuorum);
        assert.equal(calls[0].options.fetchSize, 10);
        assert.equal(calls[0].options.pageState, "0001aa");
        assert.deepEqual(page, {
            items: [{ id: BOOKING_ID, tripId: TRIP_ID, seats: 2, status: "confirmed", createdAt }],
            nextCursor: "0001ab",
        });
    });

    it("findTripDetailsById converts BigDecimal price to number and handles null price safely", async () => {
        const departureTime = new Date("2026-12-18T17:30:00.000Z");
        let call = 0;
        const fakeCassandra = {
            async execute() {
                call += 1;
                return {
                    first: () => ({
                        trip_id: { toString: () => TRIP_ID },
                        driver_id: { toString: () => DRIVER_ID },
                        origin_city: "Limoges",
                        origin_lat: 45.8336,
                        origin_lon: 1.2611,
                        destination_city: "Bordeaux",
                        destination_lat: 44.8378,
                        destination_lon: -0.5792,
                        departure_time: departureTime,
                        price: call === 1 ? { toString: () => "18.5" } : null,
                        seats_total: 3,
                        seats_left: 1,
                        status: "planned",
                        pets: false,
                        smoking: false,
                        luggage: "medium",
                    }),
                };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        const trip = await model.findTripDetailsById(TRIP_ID);
        assert.equal(trip.price, 18.5);

        const tripWithNullPrice = await model.findTripDetailsById(TRIP_ID);
        assert.equal(tripWithNullPrice.price, null);
    });
});
