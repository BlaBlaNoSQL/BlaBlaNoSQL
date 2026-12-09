import { describe, it } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { createBookingModel } from "../../models/booking.model.js";

const { consistencies } = cassandra.types;

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const DRIVER_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const BOOKING_ID = "44444444-4444-4444-8444-444444444444";

describe("bookingModel", () => {
    it("findTripForBooking uses a prepared LOCAL_QUORUM query and maps the row", async () => {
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

    it("decrementTripSeats returns new seatsLeft when applied and current values when refused", async () => {
        let attempt = 0;
        const fakeCassandra = {
            async execute() {
                attempt += 1;
                if (attempt === 1) return { wasApplied: () => true };
                return { wasApplied: () => false, first: () => ({ seats_left: 0, status: "planned" }) };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );

        assert.deepEqual(await model.decrementTripSeats({ tripId: TRIP_ID, expectedSeatsLeft: 3, seats: 2 }), {
            applied: true,
            seatsLeft: 1,
        });
        assert.deepEqual(await model.decrementTripSeats({ tripId: TRIP_ID, expectedSeatsLeft: 1, seats: 1 }), {
            applied: false,
            currentSeatsLeft: 0,
            currentStatus: "planned",
        });
    });

    it("writeBookingTables writes bookings and bookings_by_user in a prepared LOCAL_QUORUM batch", async () => {
        const batches = [];
        const fakeCassandra = {
            async batch(queries, options) {
                batches.push({ queries, options });
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        await model.writeBookingTables({
            bookingId: BOOKING_ID,
            tripId: TRIP_ID,
            userId: USER_ID,
            seats: 2,
            createdAt: new Date("2026-12-09T12:00:00Z"),
        });

        assert.equal(batches.length, 1);
        assert.equal(batches[0].queries.length, 2);
        assert.match(batches[0].queries[0].query, /INSERT INTO bookings /);
        assert.match(batches[0].queries[1].query, /INSERT INTO bookings_by_user /);
        assert.equal(batches[0].options.prepare, true);
        assert.equal(batches[0].options.consistency, consistencies.localQuorum);
    });

    it("publishBookingCreated sends booking.created event to Redis Stream events:trips", async () => {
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
        await model.publishBookingCreated({
            bookingId: BOOKING_ID,
            tripId: TRIP_ID,
            seatsLeft: 1,
            occurredAt,
        });

        assert.equal(xAddCalls.length, 1);
        assert.equal(xAddCalls[0].stream, "events:trips");
        assert.equal(xAddCalls[0].id, "*");
        assert.deepEqual(JSON.parse(xAddCalls[0].message.data), {
            type: "booking.created",
            id: BOOKING_ID,
            occurredAt: occurredAt.toISOString(),
            payload: { tripId: TRIP_ID, seatsLeft: 1 },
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
                    pageState: "next-token",
                };
            },
        };

        const model = createBookingModel(
            () => fakeCassandra,
            () => undefined,
        );
        const page = await model.findByUser(USER_ID, { limit: 10, cursor: "prev-token" });

        assert.equal(calls.length, 1);
        assert.match(calls[0].query, /FROM bookings_by_user WHERE user_id = \?/);
        assert.equal(calls[0].options.prepare, true);
        assert.equal(calls[0].options.consistency, consistencies.localQuorum);
        assert.equal(calls[0].options.fetchSize, 10);
        assert.equal(calls[0].options.pageState, "prev-token");
        assert.deepEqual(page, {
            items: [{ id: BOOKING_ID, tripId: TRIP_ID, seats: 2, status: "confirmed", createdAt }],
            nextCursor: "next-token",
        });
    });

    it("findTripDetailsById converts BigDecimal price to number and returns full trip details", async () => {
        const departureTime = new Date("2026-12-18T17:30:00.000Z");
        const fakeCassandra = {
            async execute() {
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
                        price: { toString: () => "18.5" },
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

        assert.deepEqual(trip, {
            id: TRIP_ID,
            driverId: DRIVER_ID,
            origin: { city: "Limoges", lat: 45.8336, lon: 1.2611 },
            destination: { city: "Bordeaux", lat: 44.8378, lon: -0.5792 },
            departureTime: departureTime.toISOString(),
            price: 18.5,
            seatsTotal: 3,
            seatsLeft: 1,
            status: "planned",
            options: { pets: false, smoking: false, luggage: "medium" },
        });
    });
});
