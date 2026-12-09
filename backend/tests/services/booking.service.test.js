import { describe, it } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import { createBookingService } from "../../services/booking.service.js";
import { AppError } from "../../utils/AppError.js";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const DRIVER_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const BOOKING_ID = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-12-09T14:00:00.000Z");

function makeDeps(overrides = {}) {
    const trip = {
        tripId: TRIP_ID,
        driverId: DRIVER_ID,
        originKey: "limoges",
        destinationKey: "bordeaux",
        departureTime: new Date("2026-12-18T17:30:00.000Z"),
        seatsLeft: 3,
        status: "planned",
        version: 1,
    };

    const calls = {
        released: [],
        restored: [],
        cancelledBookings: [],
        userBookingWrites: [],
        copiesUpdated: [],
        createdEvents: [],
        cancelledEvents: [],
    };

    const bookings = {
        async findTripForBooking() {
            return trip;
        },
        async claimPassengerSlot() {
            return true;
        },
        async releasePassengerSlot(args) {
            calls.released.push(args);
            return { outcome: "released" };
        },
        async decrementTripSeats({ expectedSeatsLeft, expectedVersion, seats }) {
            return { applied: true, seatsLeft: expectedSeatsLeft - seats, version: (expectedVersion ?? 0) + 1 };
        },
        async restoreTripSeats(args) {
            calls.restored.push(args);
            return { applied: true, seatsLeft: args.expectedSeatsLeft + args.seats, version: (args.expectedVersion ?? 0) + 1 };
        },
        async insertBooking({ createdAt }) {
            return { status: "confirmed", createdAt };
        },
        async cancelBooking(args) {
            calls.cancelledBookings.push(args);
        },
        async writeBookingByUser(args) {
            calls.userBookingWrites.push(args);
        },
        async confirmPassengerSlot() {
            return true;
        },
        async updateTripSeatsCopies(args) {
            calls.copiesUpdated.push(args);
        },
        async publishBookingCreated(args) {
            calls.createdEvents.push(args);
        },
        async publishBookingCancelled(args) {
            calls.cancelledEvents.push(args);
        },
        ...overrides.bookings,
    };

    const users = {
        async findById() {
            return { userId: USER_ID, firstName: "Alice", lastName: "Martin" };
        },
        ...overrides.users,
    };

    const service = createBookingService({
        bookings,
        users,
        generateId: () => BOOKING_ID,
        now: () => NOW,
    });

    return { service, calls };
}

describe("bookingService.reserve", () => {
    it("reserves seats, bumps version, publishes booking.created with version and returns the booking", async () => {
        const { service, calls } = makeDeps();

        const booking = await service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 2 });

        assert.deepEqual(booking, {
            id: BOOKING_ID,
            tripId: TRIP_ID,
            userId: USER_ID,
            seats: 2,
            status: "confirmed",
            createdAt: NOW.toISOString(),
        });
        assert.equal(calls.copiesUpdated.length, 1);
        assert.equal(calls.copiesUpdated[0].seatsLeft, 1);
        assert.deepEqual(calls.createdEvents, [
            { bookingId: BOOKING_ID, tripId: TRIP_ID, seatsLeft: 1, version: 2, occurredAt: NOW },
        ]);
    });

    it("throws 404 TRIP_NOT_FOUND when trip does not exist", async () => {
        const { service } = makeDeps({ bookings: { findTripForBooking: async () => null } });

        await assert.rejects(
            () => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 1 }),
            (err) => err instanceof AppError && err.status === 404 && err.code === "TRIP_NOT_FOUND",
        );
    });

    it("throws 403 when driver tries to book their own trip", async () => {
        const { service } = makeDeps();

        await assert.rejects(
            () => service.reserve({ tripId: TRIP_ID, userId: DRIVER_ID, seats: 1 }),
            (err) => err instanceof AppError && err.status === 403 && err.code === "FORBIDDEN",
        );
    });

    it("throws 409 TRIP_NOT_PLANNED when trip is not planned", async () => {
        const { service } = makeDeps({
            bookings: {
                findTripForBooking: async () => ({
                    tripId: TRIP_ID,
                    driverId: DRIVER_ID,
                    seatsLeft: 2,
                    status: "cancelled",
                    version: 1,
                }),
            },
        });

        await assert.rejects(
            () => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 1 }),
            (err) => err instanceof AppError && err.status === 409 && err.code === "TRIP_NOT_PLANNED",
        );
    });

    it("throws 409 NO_SEATS_LEFT when requested seats exceed seatsLeft", async () => {
        const { service } = makeDeps();

        await assert.rejects(
            () => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 4 }),
            (err) => err instanceof AppError && err.status === 409 && err.code === "NO_SEATS_LEFT",
        );
    });

    it("throws 409 ALREADY_BOOKED when passenger already holds an active booking", async () => {
        const { service } = makeDeps({ bookings: { claimPassengerSlot: async () => false } });

        await assert.rejects(
            () => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 1 }),
            (err) => err instanceof AppError && err.status === 409 && err.code === "ALREADY_BOOKED",
        );
    });

    it("retries decrementTripSeats on concurrent version/seat updates and succeeds", async () => {
        let attempts = 0;
        const { service } = makeDeps({
            bookings: {
                async decrementTripSeats({ expectedSeatsLeft, expectedVersion, seats }) {
                    attempts += 1;
                    if (attempts === 1) {
                        return {
                            applied: false,
                            exists: true,
                            currentSeatsLeft: 2,
                            currentStatus: "planned",
                            currentVersion: 2,
                        };
                    }
                    assert.equal(expectedSeatsLeft, 2);
                    assert.equal(expectedVersion, 2);
                    return { applied: true, seatsLeft: expectedSeatsLeft - seats, version: expectedVersion + 1 };
                },
            },
        });

        const booking = await service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 2 });
        assert.equal(attempts, 2);
        assert.equal(booking.status, "confirmed");
    });

    it("retries up to 5 times on LWT contention then releases slot and throws 503", async () => {
        let attempts = 0;
        const { service, calls } = makeDeps({
            bookings: {
                async decrementTripSeats() {
                    attempts += 1;
                    return {
                        applied: false,
                        exists: true,
                        currentSeatsLeft: 3,
                        currentStatus: "planned",
                        currentVersion: attempts + 1,
                    };
                },
            },
        });

        await assert.rejects(
            () => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 1 }),
            (err) => err instanceof AppError && err.status === 503 && err.code === "SERVICE_UNAVAILABLE",
        );
        assert.equal(attempts, 5);
        assert.equal(calls.released.length, 1);
        assert.equal(calls.released[0].bookingId, BOOKING_ID);
    });

    it("releases the pending slot when the database goes down while taking the seats", async () => {
        const { service, calls } = makeDeps({
            bookings: {
                async decrementTripSeats() {
                    throw new cassandra.errors.NoHostAvailableError({});
                },
            },
        });

        const originalError = console.error;
        console.error = () => {};
        try {
            await assert.rejects(
                () => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 1 }),
                (err) => err instanceof AppError && err.status === 503 && err.code === "SERVICE_UNAVAILABLE",
            );
        } finally {
            console.error = originalError;
        }
        assert.equal(calls.released.length, 1);
        assert.deepEqual(calls.released[0], { tripId: TRIP_ID, userId: USER_ID, bookingId: BOOKING_ID });
    });

    it("compensates in order (slot -> retry restore seats -> booking.cancelled -> cancel bookings) when step 4 fails", async () => {
        const order = [];
        let restoreAttempt = 0;
        const { service, calls } = makeDeps({
            bookings: {
                async confirmPassengerSlot() {
                    return false;
                },
                async releasePassengerSlot(args) {
                    order.push("release");
                    calls.released.push(args);
                    return { outcome: "released" };
                },
                async restoreTripSeats(args) {
                    order.push("restore");
                    calls.restored.push(args);
                    restoreAttempt += 1;
                    if (restoreAttempt === 1) {
                        return { applied: false, exists: true, currentSeatsLeft: 0, currentVersion: 3 };
                    }
                    return { applied: true, seatsLeft: args.expectedSeatsLeft + args.seats, version: args.expectedVersion + 1 };
                },
                async publishBookingCancelled(args) {
                    order.push("event");
                    calls.cancelledEvents.push(args);
                },
                async cancelBooking(args) {
                    order.push("cancelBooking");
                    calls.cancelledBookings.push(args);
                },
                async writeBookingByUser(args) {
                    if (args.status === "cancelled") order.push("cancelUserBooking");
                    calls.userBookingWrites.push(args);
                },
            },
        });

        await assert.rejects(() => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 2 }));

        assert.deepEqual(order, ["release", "restore", "restore", "event", "cancelBooking", "cancelUserBooking"]);
        assert.deepEqual(calls.cancelledEvents, [
            { bookingId: BOOKING_ID, tripId: TRIP_ID, seatsLeft: 2, version: 4, occurredAt: NOW },
        ]);
        assert.deepEqual(calls.cancelledBookings, [{ bookingId: BOOKING_ID }]);
    });

    it("returns 201 without restoring seats when step 4 failed after actually confirming the slot", async () => {
        const { service, calls } = makeDeps({
            bookings: {
                async confirmPassengerSlot() {
                    throw new cassandra.errors.OperationTimedOutError("timeout");
                },
                async releasePassengerSlot(args) {
                    calls.released.push(args);
                    return { outcome: "already_confirmed" };
                },
            },
        });

        const originalError = console.error;
        console.error = () => {};
        let booking;
        try {
            booking = await service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 2 });
        } finally {
            console.error = originalError;
        }

        assert.equal(booking.status, "confirmed");
        assert.equal(calls.restored.length, 0);
        assert.equal(calls.cancelledBookings.length, 0);
        assert.equal(calls.createdEvents.length, 1);
    });

    it("does not compensate when insertBooking times out with unknown outcome (503)", async () => {
        const { service, calls } = makeDeps({
            bookings: {
                async insertBooking() {
                    throw AppError.serviceUnavailable();
                },
            },
        });

        await assert.rejects(
            () => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 1 }),
            (err) => err instanceof AppError && err.status === 503,
        );
        assert.equal(calls.released.length, 0);
        assert.equal(calls.restored.length, 0);
    });

    it("turns a Cassandra outage into 503 SERVICE_UNAVAILABLE", async () => {
        const { service } = makeDeps({
            bookings: {
                async findTripForBooking() {
                    throw new cassandra.errors.NoHostAvailableError({});
                },
            },
        });

        const originalError = console.error;
        console.error = () => {};
        try {
            await assert.rejects(
                () => service.reserve({ tripId: TRIP_ID, userId: USER_ID, seats: 1 }),
                (err) => err instanceof AppError && err.status === 503 && err.code === "SERVICE_UNAVAILABLE",
            );
        } finally {
            console.error = originalError;
        }
    });
});

describe("bookingService.listByUser", () => {
    it("returns an empty list without reading trips when the user has no bookings", async () => {
        let tripReads = 0;
        const { service } = makeDeps({
            bookings: {
                async findByUser() {
                    return { items: [], nextCursor: null };
                },
                async findTripDetailsById() {
                    tripReads += 1;
                    return null;
                },
            },
        });

        const result = await service.listByUser({ userId: USER_ID, limit: 10 });

        assert.deepEqual(result, { items: [], pagination: { limit: 10, nextCursor: null } });
        assert.equal(tripReads, 0);
    });

    it("enriches bookings with trip details in parallel and returns trip: null for deleted trips", async () => {
        const DELETED_TRIP_ID = "55555555-5555-4555-8555-555555555555";
        const readTripIds = [];
        const tripDetails = {
            id: TRIP_ID,
            driverId: DRIVER_ID,
            origin: { city: "Limoges", lat: 45.8336, lon: 1.2611 },
            destination: { city: "Bordeaux", lat: 44.8378, lon: -0.5792 },
            departureTime: "2026-12-18T17:30:00.000Z",
            price: 18.5,
            seatsTotal: 3,
            seatsLeft: 1,
            status: "planned",
            options: { pets: false, smoking: false, luggage: "medium" },
        };

        const { service } = makeDeps({
            bookings: {
                async findByUser() {
                    return {
                        items: [
                            { id: BOOKING_ID, tripId: TRIP_ID, seats: 2, status: "confirmed", createdAt: NOW },
                            {
                                id: "66666666-6666-4666-8666-666666666666",
                                tripId: DELETED_TRIP_ID,
                                seats: 1,
                                status: "cancelled",
                                createdAt: NOW,
                            },
                        ],
                        nextCursor: "0001ab",
                    };
                },
                async findTripDetailsById(id) {
                    readTripIds.push(id);
                    return id === TRIP_ID ? tripDetails : null;
                },
            },
        });

        const result = await service.listByUser({ userId: USER_ID, limit: 20 });

        assert.deepEqual(readTripIds, [TRIP_ID, DELETED_TRIP_ID]);
        assert.deepEqual(result, {
            items: [
                {
                    id: BOOKING_ID,
                    tripId: TRIP_ID,
                    seats: 2,
                    status: "confirmed",
                    createdAt: NOW.toISOString(),
                    trip: tripDetails,
                },
                {
                    id: "66666666-6666-4666-8666-666666666666",
                    tripId: DELETED_TRIP_ID,
                    seats: 1,
                    status: "cancelled",
                    createdAt: NOW.toISOString(),
                    trip: null,
                },
            ],
            pagination: { limit: 20, nextCursor: "0001ab" },
        });
    });

    it("turns a Cassandra outage into 503 SERVICE_UNAVAILABLE", async () => {
        const { service } = makeDeps({
            bookings: {
                async findByUser() {
                    throw new cassandra.errors.NoHostAvailableError({});
                },
            },
        });

        const originalError = console.error;
        console.error = () => {};
        try {
            await assert.rejects(
                () => service.listByUser({ userId: USER_ID }),
                (err) => err instanceof AppError && err.status === 503 && err.code === "SERVICE_UNAVAILABLE",
            );
        } finally {
            console.error = originalError;
        }
    });
});
