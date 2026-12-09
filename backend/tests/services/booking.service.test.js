import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import cassandra from "cassandra-driver";
import {
    createBookingService,
    MAX_FINAL_READS,
    MAX_GIVE_BACK_TRIES,
    MAX_SENDS,
    MAX_TRIP_TRIES,
} from "../../services/booking.service.js";
import { AppError } from "../../utils/AppError.js";

const TRIP = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c";
const DRIVER = "d0000000-0000-4000-8000-000000000001";
const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOB = "a0000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-12-18T17:30:00.000Z");

const KEYS = { originKey: "paris", destinationKey: "lyon", departureTime: new Date("2026-12-20T08:00:00.000Z") };
const timeout = () => new cassandra.errors.OperationTimedOutError("Client timeout");
const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * In-memory stand-in for bookingModel with the semantics of Cassandra lightweight transactions: each call is atomic,
 * and yields once before running so that concurrent requests interleave as they would against a real cluster.
 */
function fakeCassandra({ seatsLeft = 3, status = "planned", version = 1 } = {}) {
    const db = {
        trip: { driverId: DRIVER, ...KEYS, seatsLeft, status, version },
        copies: [],
        rows: new Map(),
        bookings: new Map(),
        byUser: new Map(),
    };
    const rowKey = (tripId, userId) => `${tripId}/${userId}`;
    const seatsChange = (check) => async (tripId, read, seats) => {
        await tick();
        const { trip } = db;
        if (!trip) return { applied: false, current: null };
        if (trip.seatsLeft !== read.seatsLeft || trip.version !== read.version || !check(trip)) {
            // Like Cassandra: only the columns of the condition (giveBackSeats has none on status)
            const current = { seatsLeft: trip.seatsLeft, version: trip.version };
            return { applied: false, current: check === planned ? { ...current, status: trip.status } : current };
        }
        trip.seatsLeft = check === planned ? read.seatsLeft - seats : read.seatsLeft + seats;
        trip.version = (read.version ?? 0) + 1;
        return { applied: true, seatsLeft: trip.seatsLeft, version: trip.version };
    };
    const planned = (trip) => trip.status === "planned";

    const model = {
        findTrip: mock.fn(async () => {
            await tick();
            return db.trip && { ...db.trip };
        }),
        takeSeats: mock.fn(seatsChange(planned)),
        giveBackSeats: mock.fn(seatsChange(() => true)),
        claimSeatRow: mock.fn(async (claim) => {
            await tick();
            const existing = db.rows.get(rowKey(claim.tripId, claim.userId));
            if (existing) return { applied: false, row: { status: existing.status, bookingId: existing.bookingId } };
            db.rows.set(rowKey(claim.tripId, claim.userId), { ...claim, status: "pending" });
            return { applied: true, row: null };
        }),
        reclaimSeatRow: mock.fn(async (claim) => {
            await tick();
            const row = db.rows.get(rowKey(claim.tripId, claim.userId));
            if (row?.status !== "cancelled") return false;
            Object.assign(row, claim, { status: "pending" });
            return true;
        }),
        setSeatRowStatus: mock.fn(async ({ tripId, userId, bookingId }, from, to) => {
            await tick();
            const row = db.rows.get(rowKey(tripId, userId));
            if (row?.status !== from || row.bookingId !== bookingId) {
                return { applied: false, row: row ? { status: row.status, bookingId: row.bookingId } : null };
            }
            row.status = to;
            return { applied: true, row: null };
        }),
        findSeatRow: mock.fn(async (tripId, userId) => {
            const row = db.rows.get(rowKey(tripId, userId));
            return row ? { status: row.status, bookingId: row.bookingId } : null;
        }),
        insertBooking: mock.fn(async (booking) => {
            await tick();
            if (db.bookings.has(booking.bookingId)) return false;
            db.bookings.set(booking.bookingId, { ...booking, status: "confirmed" });
            return true;
        }),
        findBooking: mock.fn(async (bookingId) => {
            const booking = db.bookings.get(bookingId);
            return booking ? { ...booking } : null;
        }),
        cancelBooking: mock.fn(async (bookingId) => {
            await tick();
            const booking = db.bookings.get(bookingId);
            if (booking?.status !== "confirmed") return false;
            booking.status = "cancelled";
            return true;
        }),
        writeUserBooking: mock.fn(async (booking) => {
            db.byUser.set(booking.bookingId, { ...booking });
        }),
        updateSeatsCopies: mock.fn(async (tripId, keys, seatsLeft) => {
            db.copies.push(seatsLeft);
        }),
        findByUser: mock.fn(async () => ({ items: [], nextCursor: null })),
        findTripDetailsById: mock.fn(async () => null),
    };
    return { db, model };
}

function setup(state) {
    const { db, model } = fakeCassandra(state);
    const events = { publish: mock.fn(async () => "1-0") };
    let n = 0;
    const newId = () => `b0000000-0000-4000-8000-00000000000${++n}`;
    const users = { findById: mock.fn(async (id) => (id === GHOST ? null : { firstName: "Alice", lastName: "Martin" })) };
    const service = createBookingService({ bookings: model, users, events, newId, now: () => NOW, pause: async () => {} });
    return { db, model, users, events, service };
}

const GHOST = "a0000000-0000-4000-8000-0000000000ff";
const ask = (userId, seats = 1) => ({ tripId: TRIP, userId, seats });
const published = (events) => events.publish.mock.calls.map((call) => call.arguments[0]);

describe("bookingService.book (Q13)", () => {
    it("books, takes the seats with a new version and publishes booking.created", async () => {
        const { db, events, service } = setup();

        const booking = await service.book(ask(ALICE, 2));

        assert.deepEqual(booking, {
            id: "b0000000-0000-4000-8000-000000000001",
            tripId: TRIP,
            userId: ALICE,
            seats: 2,
            status: "confirmed",
            createdAt: NOW,
        });
        assert.deepEqual([db.trip.seatsLeft, db.trip.version], [1, 2]);
        assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "confirmed");
        assert.equal(db.bookings.get(booking.id).status, "confirmed");
        assert.equal(db.byUser.get(booking.id).status, "confirmed");
        assert.deepEqual(published(events), [
            {
                type: "booking.created",
                id: booking.id,
                occurredAt: "2026-12-18T17:30:00.000Z",
                payload: { tripId: TRIP, seatsLeft: 1, version: 2 },
            },
        ]);
    });

    it("lets only one of two simultaneous bookings take the last seat", async () => {
        const { db, events, service } = setup({ seatsLeft: 1 });

        const results = await Promise.allSettled([service.book(ask(ALICE)), service.book(ask(BOB))]);

        const ok = results.filter((r) => r.status === "fulfilled");
        const refused = results.filter((r) => r.status === "rejected");
        assert.equal(ok.length, 1);
        assert.equal(refused.length, 1);
        assert.equal(refused[0].reason.status, 409);
        assert.equal(refused[0].reason.code, "NO_SEATS_LEFT");
        assert.equal(db.trip.seatsLeft, 0);
        assert.equal(events.publish.mock.callCount(), 1);
        // The loser's row is released: they may book again later
        const loser = ok[0].value.userId === ALICE ? BOB : ALICE;
        assert.equal(db.rows.get(`${TRIP}/${loser}`).status, "cancelled");
    });

    it("never overbooks under many simultaneous requests", async () => {
        const { db, service } = setup({ seatsLeft: 3 });
        const users = Array.from({ length: 6 }, (_, i) => `c0000000-0000-4000-8000-00000000000${i}`);

        const results = await Promise.allSettled(users.map((userId) => service.book(ask(userId))));

        const ok = results.filter((r) => r.status === "fulfilled").length;
        assert.ok(ok <= 3);
        assert.equal(db.trip.seatsLeft, 3 - ok);
        for (const r of results.filter((r) => r.status === "rejected")) {
            assert.ok([409, 503].includes(r.reason.status), r.reason.message);
        }
    });

    it("refuses a second booking by the same passenger with 409 ALREADY_BOOKED", async () => {
        const { db, service } = setup();
        await service.book(ask(ALICE));

        await assert.rejects(service.book(ask(ALICE)), { status: 409, code: "ALREADY_BOOKED" });
        assert.equal(db.trip.seatsLeft, 2);
    });

    it("takes back the row of a cancelled booking for a new one", async () => {
        const { db, service } = setup();
        const first = await service.book(ask(ALICE));
        await service.cancel({ bookingId: first.id, userId: ALICE });

        const second = await service.book(ask(ALICE));

        assert.notEqual(second.id, first.id);
        assert.equal(db.rows.get(`${TRIP}/${ALICE}`).bookingId, second.id);
        assert.equal(db.bookings.get(first.id).status, "cancelled");
        assert.equal(db.trip.seatsLeft, 2);
    });

    for (const [label, state, request, expected] of [
        ["a missing trip", null, ask(ALICE), { status: 404, code: "TRIP_NOT_FOUND" }],
        ["one's own trip", {}, ask(DRIVER), { status: 403 }],
        ["more seats than left", { seatsLeft: 1 }, ask(ALICE, 2), { status: 409, code: "NO_SEATS_LEFT" }],
        ["a trip no longer planned", { status: "started" }, ask(ALICE), { status: 409, code: "TRIP_NOT_PLANNED" }],
    ]) {
        it(`refuses ${label} before writing anything`, async () => {
            const { db, model, events, service } = setup(state ?? {});
            if (state === null) db.trip = null;

            await assert.rejects(service.book(request), expected);
            assert.equal(model.claimSeatRow.mock.callCount(), 0);
            assert.equal(events.publish.mock.callCount(), 0);
        });
    }

    it("refuses at step 2 once another booking took the last seat", async () => {
        const { db, model, service } = setup({ seatsLeft: 1 });
        // Another booking takes the seat between the check and step 2
        model.claimSeatRow.mock.mockImplementationOnce(async (claim) => {
            db.trip.seatsLeft = 0;
            db.trip.version = 2;
            db.rows.set(`${TRIP}/${claim.userId}`, { ...claim, status: "pending" });
            return { applied: true, row: null };
        });

        await assert.rejects(service.book(ask(ALICE)), { code: "NO_SEATS_LEFT" });
        assert.equal(model.takeSeats.mock.callCount(), 1);
        assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "cancelled");
    });

    it("answers 503 after MAX_TRIP_TRIES refusals and releases the row", async () => {
        const { db, model, service } = setup();
        model.takeSeats.mock.mockImplementation(async () => ({
            applied: false,
            current: { seatsLeft: 3, status: "planned", version: 9 },
        }));

        await assert.rejects(service.book(ask(ALICE)), { status: 503 });
        assert.equal(model.takeSeats.mock.callCount(), MAX_TRIP_TRIES);
        assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "cancelled");
    });

    it("refuses with 409 when the trip is deleted during step 2", async () => {
        const { db, model, service } = setup();
        model.takeSeats.mock.mockImplementationOnce(async () => {
            db.trip = null;
            return { applied: false, current: null };
        });

        await assert.rejects(service.book(ask(ALICE)), { status: 409 });
        assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "cancelled");
    });

    it("leaves the row pending when step 2 times out: the seats may be taken (known limit)", async () => {
        const { db, model, service } = setup();
        model.takeSeats.mock.mockImplementationOnce(async () => Promise.reject(timeout()));

        await assert.rejects(service.book(ask(ALICE)), { status: 503 });
        assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "pending");
    });

    it("passes a null version of an old trip to the condition as it is", async () => {
        const { db, model, events, service } = setup({ version: null });

        await service.book(ask(ALICE));

        assert.equal(model.takeSeats.mock.calls[0].arguments[1].version, null);
        assert.equal(db.trip.version, 1);
        assert.equal(published(events)[0].payload.version, 1);
    });

    describe("step 3 (booking row)", () => {
        it("reads the row back after a timeout and goes on when it was written", async () => {
            const { db, model, service } = setup();
            model.insertBooking.mock.mockImplementationOnce(async (booking) => {
                db.bookings.set(booking.bookingId, { ...booking, status: "confirmed" });
                throw timeout();
            });

            const booking = await service.book(ask(ALICE));

            assert.equal(booking.status, "confirmed");
            assert.equal(model.insertBooking.mock.callCount(), 1);
            assert.equal(db.byUser.get(booking.id).status, "confirmed");
        });

        it("sends again after a timeout when the row is absent", async () => {
            const { model, service } = setup();
            model.insertBooking.mock.mockImplementationOnce(async () => Promise.reject(timeout()));

            assert.equal((await service.book(ask(ALICE))).status, "confirmed");
            assert.equal(model.insertBooking.mock.callCount(), 2);
        });

        it(`answers 503 after ${MAX_SENDS} sends in doubt, without undoing (known limit)`, async () => {
            const { db, model, events, service } = setup();
            model.insertBooking.mock.mockImplementation(async () => Promise.reject(timeout()));

            await assert.rejects(service.book(ask(ALICE)), { status: 503 });
            assert.equal(model.insertBooking.mock.callCount(), MAX_SENDS);
            assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "pending");
            assert.equal(events.publish.mock.callCount(), 0);
        });

        it("gives the seats back when the write certainly failed, and publishes booking.cancelled", async () => {
            const { db, model, events, service } = setup();
            const refused = new Error("write refused");
            model.insertBooking.mock.mockImplementationOnce(async () => Promise.reject(refused));

            await assert.rejects(service.book(ask(ALICE)), (err) => err === refused);

            assert.deepEqual([db.trip.seatsLeft, db.trip.version], [3, 3]);
            assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "cancelled");
            assert.deepEqual(
                published(events).map((e) => [e.type, e.payload.seatsLeft, e.payload.version]),
                [["booking.cancelled", 3, 3]],
            );
        });
    });

    describe("step 4 (confirm)", () => {
        it("undoes everything when the confirmation fails", async () => {
            const { db, model, service } = setup();
            const original = model.setSeatRowStatus.mock;
            let calls = 0;
            original.mockImplementation(async (key, from, to) => {
                calls++;
                if (to === "confirmed") throw new Error("confirm refused");
                const row = db.rows.get(`${key.tripId}/${key.userId}`);
                if (row?.status !== from || row.bookingId !== key.bookingId) return { applied: false, row };
                row.status = to;
                return { applied: true, row: null };
            });

            await assert.rejects(service.book(ask(ALICE)), /confirm refused/);

            const bookingId = "b0000000-0000-4000-8000-000000000001";
            assert.equal(db.trip.seatsLeft, 3);
            assert.equal(db.bookings.get(bookingId).status, "cancelled");
            assert.equal(db.byUser.get(bookingId).status, "cancelled");
            assert.ok(calls >= 2);
        });

        it("answers 201 when the confirmation went through despite its error", async () => {
            const { db, model, events, service } = setup();
            model.setSeatRowStatus.mock.mockImplementationOnce(async (key) => {
                db.rows.get(`${key.tripId}/${key.userId}`).status = "confirmed";
                throw timeout();
            });

            const booking = await service.book(ask(ALICE));

            assert.equal(booking.status, "confirmed");
            assert.equal(db.trip.seatsLeft, 2);
            assert.equal(db.bookings.get(booking.id).status, "confirmed");
            assert.equal(published(events)[0].type, "booking.created");
        });

        it("ends the cancellation when the passenger cancelled meanwhile", async () => {
            const { db, model, events, service } = setup();
            const findBooking = model.findBooking.mock;
            findBooking.mockImplementation(async (bookingId, options) => {
                const booking = db.bookings.get(bookingId);
                if (options?.serial && booking) booking.status = "cancelled"; // cancelled just before step 4 reads it
                return booking ? { ...booking } : null;
            });

            await assert.rejects(service.book(ask(ALICE)), { status: 409, code: "BOOKING_CANCELLED" });

            assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "cancelled");
            assert.equal(db.trip.seatsLeft, 3);
            assert.deepEqual(
                published(events).map((e) => e.type),
                ["booking.cancelled"],
            );
        });

        it("settles a compensation in doubt by reading the row", async () => {
            const { db, model, service } = setup();
            model.setSeatRowStatus.mock.mockImplementation(async (key, from, to) => {
                const row = db.rows.get(`${key.tripId}/${key.userId}`);
                if (to === "confirmed") throw new Error("confirm refused");
                row.status = to; // applied, but the answer is lost
                throw timeout();
            });

            await assert.rejects(service.book(ask(ALICE)), /confirm refused/);
            assert.equal(model.findSeatRow.mock.callCount(), 1);
            assert.equal(db.trip.seatsLeft, 3);
        });
    });
});

describe("bookingService.cancel (Q14)", () => {
    async function booked(state) {
        const ctx = setup(state);
        const booking = await ctx.service.book(ask(ALICE, 2));
        ctx.events.publish.mock.resetCalls();
        return { ...ctx, booking };
    }

    it("cancels, gives the seats back once and publishes booking.cancelled with the new version", async () => {
        const { db, events, service, booking } = await booked();

        await service.cancel({ bookingId: booking.id, userId: ALICE });

        assert.deepEqual([db.trip.seatsLeft, db.trip.version], [3, 3]);
        assert.equal(db.bookings.get(booking.id).status, "cancelled");
        assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "cancelled");
        assert.equal(db.byUser.get(booking.id).status, "cancelled");
        assert.deepEqual(published(events), [
            {
                type: "booking.cancelled",
                id: booking.id,
                occurredAt: "2026-12-18T17:30:00.000Z",
                payload: { tripId: TRIP, seatsLeft: 3, version: 3 },
            },
        ]);
    });

    it("gives the seats back only once for two simultaneous cancellations", async () => {
        const { db, service, booking } = await booked();

        await Promise.all([
            service.cancel({ bookingId: booking.id, userId: ALICE }),
            service.cancel({ bookingId: booking.id, userId: ALICE }),
        ]);

        assert.equal(db.trip.seatsLeft, 3);
    });

    it("is idempotent: a second cancellation gives nothing back and republishes the version read", async () => {
        const { db, events, service, booking } = await booked();
        await service.cancel({ bookingId: booking.id, userId: ALICE });
        events.publish.mock.resetCalls();

        await service.cancel({ bookingId: booking.id, userId: ALICE });

        assert.deepEqual([db.trip.seatsLeft, db.trip.version], [3, 3]);
        assert.deepEqual(published(events)[0].payload, { tripId: TRIP, seatsLeft: 3, version: 3 });
    });

    it("ends a cancellation cut after step 2 (booking cancelled, row still confirmed)", async () => {
        const { db, service, booking } = await booked();
        db.bookings.get(booking.id).status = "cancelled";

        await service.cancel({ bookingId: booking.id, userId: ALICE });

        assert.equal(db.trip.seatsLeft, 3);
        assert.equal(db.rows.get(`${TRIP}/${ALICE}`).status, "cancelled");
    });

    it("publishes nothing when the trip was deleted", async () => {
        const { db, events, service, booking } = await booked();
        db.trip = null;

        await service.cancel({ bookingId: booking.id, userId: ALICE });

        assert.equal(db.bookings.get(booking.id).status, "cancelled");
        assert.equal(db.byUser.get(booking.id).status, "cancelled");
        assert.equal(events.publish.mock.callCount(), 0);
    });

    it("publishes nothing for an old trip without version when no seats are given back", async () => {
        const { db, events, service, booking } = await booked();
        await service.cancel({ bookingId: booking.id, userId: ALICE });
        db.trip.version = null;
        events.publish.mock.resetCalls();

        await service.cancel({ bookingId: booking.id, userId: ALICE });
        assert.equal(events.publish.mock.callCount(), 0);
    });

    it("answers 404 BOOKING_NOT_FOUND and 403 for someone else's booking", async () => {
        const { model, service, booking } = await booked();

        await assert.rejects(service.cancel({ bookingId: "b0000000-0000-4000-8000-000000000009", userId: ALICE }), {
            status: 404,
            code: "BOOKING_NOT_FOUND",
        });
        await assert.rejects(service.cancel({ bookingId: booking.id, userId: BOB }), { status: 403 });
        assert.equal(model.cancelBooking.mock.callCount(), 0);
    });

    it("turns a Cassandra outage into 503", async () => {
        const { model, service } = setup();
        model.findBooking.mock.mockImplementation(async () => Promise.reject(new cassandra.errors.NoHostAvailableError({})));
        const logError = mock.method(console, "error", () => {});

        try {
            await assert.rejects(service.cancel({ bookingId: ALICE, userId: ALICE }), (err) => {
                assert.ok(err instanceof AppError);
                return err.status === 503;
            });
        } finally {
            logError.mock.restore();
        }
    });
});

describe("bookingService: cases raised in review (PR #101)", () => {
    const outage = () => new cassandra.errors.NoHostAvailableError({});
    const quiet = (t) => t.mock.method(console, "error", () => {});
    const rowOf = (db, user = ALICE) => db.rows.get(`${TRIP}/${user}`);

    it("step 3: undoes nothing when the read-back fails after a send in doubt", async (t) => {
        quiet(t);
        const { db, model, service } = setup();
        model.insertBooking.mock.mockImplementation(async (booking) => {
            db.bookings.set(booking.bookingId, { ...booking, status: "confirmed" });
            throw timeout();
        });
        model.findBooking.mock.mockImplementation(async () => Promise.reject(timeout()));

        await assert.rejects(service.book(ask(ALICE)), { status: 503 });
        assert.equal(model.giveBackSeats.mock.callCount(), 0);
        assert.equal(rowOf(db).status, "pending");
        assert.equal(db.trip.seatsLeft, 2);
    });

    it("step 1: goes on when the claim in doubt was applied", async () => {
        const { db, model, service } = setup();
        model.claimSeatRow.mock.mockImplementationOnce(async (claim) => {
            db.rows.set(`${claim.tripId}/${claim.userId}`, { ...claim, status: "pending" });
            throw timeout();
        });

        assert.equal((await service.book(ask(ALICE))).status, "confirmed");
        assert.equal(model.claimSeatRow.mock.callCount(), 1);
        assert.equal(model.findSeatRow.mock.callCount(), 1);
    });

    it("step 1: sends the claim again when it was not applied, and answers 503 after MAX_SENDS doubts", async () => {
        const first = setup();
        first.model.claimSeatRow.mock.mockImplementationOnce(async () => Promise.reject(timeout()));
        assert.equal((await first.service.book(ask(ALICE))).status, "confirmed");
        assert.equal(first.model.claimSeatRow.mock.callCount(), 2);

        const always = setup();
        always.model.claimSeatRow.mock.mockImplementation(async () => Promise.reject(timeout()));
        await assert.rejects(always.service.book(ask(ALICE)), { status: 503 });
        assert.equal(always.model.claimSeatRow.mock.callCount(), MAX_SENDS);
        assert.equal(always.model.takeSeats.mock.callCount(), 0);
    });

    it("step 1: goes on when taking back a cancelled row is in doubt but applied", async () => {
        const { db, model, service } = setup();
        db.rows.set(`${TRIP}/${ALICE}`, { status: "cancelled", bookingId: "b0000000-0000-4000-8000-000000000099" });
        model.reclaimSeatRow.mock.mockImplementationOnce(async (claim) => {
            Object.assign(db.rows.get(`${TRIP}/${ALICE}`), claim, { status: "pending" });
            throw timeout();
        });

        assert.equal((await service.book(ask(ALICE))).status, "confirmed");
    });

    it("step 2: tries again when the trip changed and books if seats are still there", async () => {
        const { db, model, service } = setup();
        model.claimSeatRow.mock.mockImplementationOnce(async (claim) => {
            db.trip.version = 7; // the driver changed the price meanwhile
            db.rows.set(`${claim.tripId}/${claim.userId}`, { ...claim, status: "pending" });
            return { applied: true, row: null };
        });

        assert.equal((await service.book(ask(ALICE))).status, "confirmed");
        assert.equal(model.takeSeats.mock.callCount(), 2);
        assert.deepEqual([db.trip.seatsLeft, db.trip.version], [2, 8]);
    });

    it("step 2: releases the row on a certain Cassandra error", async (t) => {
        quiet(t);
        const { db, model, service } = setup();
        model.takeSeats.mock.mockImplementationOnce(async () => Promise.reject(outage()));

        await assert.rejects(service.book(ask(ALICE)), { status: 503 });
        assert.equal(rowOf(db).status, "cancelled");
    });

    it("step 2: keeps the first error when releasing the row fails too", async (t) => {
        const logError = quiet(t);
        const { model, service } = setup();
        model.takeSeats.mock.mockImplementationOnce(async () => Promise.reject(outage()));
        model.setSeatRowStatus.mock.mockImplementation(async () => Promise.reject(new Error("release failed")));

        await assert.rejects(service.book(ask(ALICE)), { status: 503 });
        assert.ok(logError.mock.calls.some((c) => /row left pending after step 2/.test(c.arguments[0])));
    });

    it("books the last seats exactly", async () => {
        const { db, service } = setup({ seatsLeft: 2 });

        await service.book(ask(ALICE, 2));
        assert.equal(db.trip.seatsLeft, 0);
    });

    it("lowercases the ids, as the driver writes them", async () => {
        const { db, events, service } = setup();

        const booking = await service.book({ ...ask(ALICE.toUpperCase()), tripId: TRIP.toUpperCase() });
        assert.equal(booking.tripId, TRIP);
        assert.equal(booking.userId, ALICE);
        assert.equal(published(events)[0].payload.tripId, TRIP);

        await service.cancel({ bookingId: booking.id.toUpperCase(), userId: ALICE.toUpperCase() });
        assert.equal(db.bookings.get(booking.id).status, "cancelled");
    });

    it("refuses one's own trip whatever the case of the id", async () => {
        const { service } = setup();
        await assert.rejects(service.book(ask(DRIVER.toUpperCase())), { status: 403 });
    });

    it("answers 409 BOOKING_CANCELLED when step 4 passed despite its error and the passenger cancelled meanwhile", async () => {
        const { db, model, events, service } = setup();
        model.setSeatRowStatus.mock.mockImplementationOnce(async (key) => {
            db.rows.get(`${key.tripId}/${key.userId}`).status = "confirmed";
            db.bookings.get(key.bookingId).status = "cancelled"; // the passenger's DELETE went through meanwhile
            throw timeout();
        });

        await assert.rejects(service.book(ask(ALICE)), { status: 409, code: "BOOKING_CANCELLED" });
        assert.equal(rowOf(db).status, "cancelled");
        assert.equal(db.trip.seatsLeft, 3);
        assert.deepEqual(
            published(events).map((e) => e.type),
            ["booking.cancelled"],
        );
    });

    it("compensation: answers 503 after MAX_SENDS releases in doubt", async () => {
        const { model, service } = setup();
        model.setSeatRowStatus.mock.mockImplementation(async (key, from, to) => {
            if (to === "confirmed") throw new Error("confirm refused");
            throw timeout(); // never applied: the row stays pending
        });

        await assert.rejects(service.book(ask(ALICE)), { status: 503 });
        assert.equal(model.findSeatRow.mock.callCount(), MAX_SENDS);
        assert.equal(model.giveBackSeats.mock.callCount(), 0);
    });

    it("compensation: gives nothing back for a row cancelled by someone else", async () => {
        const { db, model, service } = setup();
        model.setSeatRowStatus.mock.mockImplementationOnce(async (key) => {
            db.rows.get(`${key.tripId}/${key.userId}`).status = "cancelled"; // e.g. by the cleanup of pending rows
            throw new Error("confirm refused");
        });

        await assert.rejects(service.book(ask(ALICE)), /confirm refused/);
        assert.equal(model.giveBackSeats.mock.callCount(), 0);
        assert.equal(db.bookings.get("b0000000-0000-4000-8000-000000000001").status, "cancelled");
    });

    it("step 4: throws when the row is no longer pending, and cancels the booking it wrote", async () => {
        const { db, model, service } = setup();
        model.setSeatRowStatus.mock.mockImplementationOnce(async (key) => {
            const row = db.rows.get(`${key.tripId}/${key.userId}`);
            Object.assign(row, { status: "pending", bookingId: "b0000000-0000-4000-8000-000000000099" });
            return { applied: false, row: { status: "pending", bookingId: row.bookingId } };
        });

        await assert.rejects(service.book(ask(ALICE)), /is no longer pending/);
        assert.equal(db.bookings.get("b0000000-0000-4000-8000-000000000001").status, "cancelled");
        assert.equal(model.giveBackSeats.mock.callCount(), 0);
    });

    it(`gives seats back with ${MAX_GIVE_BACK_TRIES} tries and pauses, then logs what to restore by hand`, async (t) => {
        const logError = quiet(t);
        const { db, model } = setup();
        const pause = mock.fn(async () => {});
        const users = { findById: async () => ({ firstName: "Alice", lastName: "Martin" }) };
        const busy = createBookingService({ bookings: model, users, events: { publish: async () => {} }, pause });
        const booking = await busy.book(ask(ALICE, 2));
        model.giveBackSeats.mock.mockImplementation(async () => ({
            applied: false,
            current: { seatsLeft: db.trip.seatsLeft, version: 99 },
        }));

        await assert.rejects(busy.cancel({ bookingId: booking.id, userId: ALICE }), { status: 503 });

        assert.equal(model.giveBackSeats.mock.callCount(), MAX_GIVE_BACK_TRIES);
        assert.equal(pause.mock.callCount(), MAX_GIVE_BACK_TRIES);
        const message = logError.mock.calls.map((c) => c.arguments[0]).find((m) => /restore by hand/.test(m));
        assert.match(message, new RegExp(`booking ${booking.id}, trip ${TRIP}, 2 seat\\(s\\)`));
    });

    it("Q14 step 3 in doubt: logs that seats may be lost, and answers 503", async (t) => {
        const logError = quiet(t);
        const { model, service } = setup();
        const booking = await service.book(ask(ALICE));
        model.setSeatRowStatus.mock.mockImplementation(async () => Promise.reject(timeout()));

        await assert.rejects(service.cancel({ bookingId: booking.id, userId: ALICE }), { status: 503 });
        assert.ok(logError.mock.calls.some((c) => /row release in doubt/.test(c.arguments[0])));
    });
});

describe("bookingService: second review round and merge with #100", () => {
    const quiet = (t) => t.mock.method(console, "error", () => {});
    const rowOf = (db, user = ALICE) => db.rows.get(`${TRIP}/${user}`);
    const FIRST = "b0000000-0000-4000-8000-000000000001";

    it("answers 404 USER_NOT_FOUND without a profile, before writing anything", async () => {
        const { model, service } = setup();
        await assert.rejects(service.book(ask(GHOST)), { status: 404, code: "USER_NOT_FOUND" });
        assert.equal(model.claimSeatRow.mock.callCount(), 0);
    });

    it("writes the names of the profile in bookings_by_trip", async () => {
        const { model, service } = setup();
        await service.book(ask(ALICE));
        const claim = model.claimSeatRow.mock.calls[0].arguments[0];
        assert.deepEqual([claim.firstName, claim.lastName], ["Alice", "Martin"]);
    });

    it("updates the seats_left copies after booking and after cancelling", async () => {
        const { db, model, service } = setup();
        const booking = await service.book(ask(ALICE, 2));
        await service.cancel({ bookingId: booking.id, userId: ALICE });

        assert.deepEqual(db.copies, [1, 3]);
        assert.deepEqual(model.updateSeatsCopies.mock.calls[0].arguments.slice(0, 2), [
            TRIP,
            { ...db.trip, seatsLeft: 3, version: 1 },
        ]);
    });

    it("leaves the copies alone when the trip changed between the read and the write (keys may be stale)", async () => {
        const { db, service } = setup();
        const other = setup();
        other.model.claimSeatRow.mock.mockImplementationOnce(async (claim) => {
            other.db.trip.version = 9; // Q8 moved the trip meanwhile
            other.db.rows.set(`${claim.tripId}/${claim.userId}`, { ...claim, status: "pending" });
            return { applied: true, row: null };
        });

        await other.service.book(ask(ALICE));
        assert.deepEqual(other.db.copies, []);
        await service.book(ask(ALICE));
        assert.deepEqual(db.copies, [2]);
    });

    it("books anyway when the copies cannot be written, and logs it", async (t) => {
        const logError = quiet(t);
        const { model, service } = setup();
        model.updateSeatsCopies.mock.mockImplementation(async () => Promise.reject(new Error("copy down")));

        assert.equal((await service.book(ask(ALICE))).status, "confirmed");
        assert.ok(logError.mock.calls.some((c) => /copies not updated/.test(c.arguments[0])));
    });

    it("step 1: sends the reclaim again when it timed out without being applied", async () => {
        const { db, model, service } = setup();
        db.rows.set(`${TRIP}/${ALICE}`, { status: "cancelled", bookingId: "b0000000-0000-4000-8000-000000000099" });
        model.reclaimSeatRow.mock.mockImplementationOnce(async () => Promise.reject(timeout()));

        assert.equal((await service.book(ask(ALICE))).status, "confirmed");
        assert.equal(model.reclaimSeatRow.mock.callCount(), 2);
    });

    it("compensation: cancels the booking even when giving the seats back fails", async (t) => {
        quiet(t);
        const { db, model, service } = setup();
        model.setSeatRowStatus.mock.mockImplementationOnce(async () => Promise.reject(new Error("confirm refused")));
        model.giveBackSeats.mock.mockImplementation(async () => Promise.reject(new Error("give back failed")));

        await assert.rejects(service.book(ask(ALICE)), /give back failed/);
        assert.equal(db.bookings.get(FIRST).status, "cancelled");
        assert.equal(db.byUser.get(FIRST).status, "cancelled");
        assert.equal(rowOf(db).status, "cancelled");
    });

    it("says the seats may already be back when giving them back timed out", async (t) => {
        const logError = quiet(t);
        const { model, service } = setup();
        const booking = await service.book(ask(ALICE));
        model.giveBackSeats.mock.mockImplementation(async () => Promise.reject(timeout()));

        await assert.rejects(service.cancel({ bookingId: booking.id, userId: ALICE }), { status: 503 });
        const message = logError.mock.calls.map((c) => c.arguments[0]).find((m) => /seat/.test(m));
        assert.match(message, /may not be given back.*check seats_left/);
    });

    it("step 3: a doubt settled by the read is no longer a doubt, a later failure is undone", async () => {
        const { db, model, service } = setup();
        model.insertBooking.mock.mockImplementationOnce(async (booking) => {
            db.bookings.set(booking.bookingId, { ...booking, status: "confirmed" });
            throw timeout();
        });
        model.writeUserBooking.mock.mockImplementationOnce(async () => Promise.reject(new Error("list down")));

        await assert.rejects(service.book(ask(ALICE)), /list down/);
        assert.equal(rowOf(db).status, "cancelled");
        assert.equal(db.trip.seatsLeft, 3);
        assert.equal(db.bookings.get(FIRST).status, "cancelled");
    });

    it(`reads the booking again after step 4, then answers 201 after ${MAX_FINAL_READS} failed reads`, async (t) => {
        const logError = quiet(t);
        const { model, events, service } = setup();
        model.findBooking.mock.mockImplementation(async () => Promise.reject(new cassandra.errors.NoHostAvailableError({})));

        assert.equal((await service.book(ask(ALICE))).status, "confirmed");
        assert.equal(model.findBooking.mock.callCount(), MAX_FINAL_READS);
        assert.deepEqual(
            published(events).map((e) => e.type),
            ["booking.created"],
        );
        assert.ok(logError.mock.calls.some((c) => /answering 201/.test(c.arguments[0])));
    });

    it("goes on with the next read when one read after step 4 fails", async () => {
        const { db, model, service } = setup();
        model.findBooking.mock.mockImplementationOnce(async (bookingId) => {
            db.bookings.get(bookingId).status = "cancelled"; // the passenger cancelled meanwhile
            throw new Error("read failed");
        });

        await assert.rejects(service.book(ask(ALICE)), { status: 409, code: "BOOKING_CANCELLED" });
        assert.equal(model.findBooking.mock.callCount(), 2);
    });
});

describe("bookingService.listByUser (Q15)", () => {
    const TRIP_2 = "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7d";
    const item = (id, tripId) => ({ id, tripId, seats: 1, status: "confirmed", createdAt: NOW });

    it("returns an empty page without reading any trip", async () => {
        const { model, service } = setup();
        assert.deepEqual(await service.listByUser({ userId: ALICE }), {
            items: [],
            pagination: { limit: 20, nextCursor: null },
        });
        assert.equal(model.findTripDetailsById.mock.callCount(), 0);
    });

    it("reads each trip once, null for a deleted trip, and passes the page through", async () => {
        const { model, service } = setup();
        model.findByUser.mock.mockImplementation(async () => ({
            items: [item("b1", TRIP), item("b2", TRIP), item("b3", TRIP_2)],
            nextCursor: "00ff",
        }));
        model.findTripDetailsById.mock.mockImplementation(async (id) => (id === TRIP ? { id } : null));

        const page = await service.listByUser({ userId: ALICE, limit: 3, cursor: "00aa" });
        assert.deepEqual(model.findByUser.mock.calls[0].arguments, [ALICE, { limit: 3, cursor: "00aa" }]);
        assert.equal(model.findTripDetailsById.mock.callCount(), 2);
        assert.deepEqual(
            page.items.map((b) => [b.id, b.trip?.id ?? null, b.createdAt]),
            [
                ["b1", TRIP, NOW.toISOString()],
                ["b2", TRIP, NOW.toISOString()],
                ["b3", null, NOW.toISOString()],
            ],
        );
        assert.deepEqual(page.pagination, { limit: 3, nextCursor: "00ff" });
    });

    it("answers 503 when Cassandra is down", async () => {
        const { model, service } = setup();
        model.findByUser.mock.mockImplementation(async () => Promise.reject(new cassandra.errors.NoHostAvailableError({})));
        await assert.rejects(service.listByUser({ userId: ALICE }), { status: 503 });
    });
});

describe("bookingService: third review round", () => {
    const quiet = (t) => t.mock.method(console, "error", () => {});

    it("Q14: writes bookings_by_user as cancelled even when giving the seats back fails", async (t) => {
        quiet(t);
        const { db, model, service } = setup();
        const booking = await service.book(ask(ALICE));
        model.giveBackSeats.mock.mockImplementation(async () => Promise.reject(new Error("give back failed")));

        await assert.rejects(service.cancel({ bookingId: booking.id, userId: ALICE }), /give back failed/);
        assert.equal(db.byUser.get(booking.id).status, "cancelled");
        assert.equal(db.bookings.get(booking.id).status, "cancelled");
    });

    it("names the booking and the trip to check when answering 201 without the final read", async (t) => {
        const logError = quiet(t);
        const { model, service } = setup();
        model.findBooking.mock.mockImplementation(async () => Promise.reject(new Error("read failed")));

        const booking = await service.book(ask(ALICE));
        const message = logError.mock.calls.map((c) => c.arguments[0]).find((m) => /answering 201/.test(m));
        assert.match(message, new RegExp(`Booking ${booking.id}, trip ${TRIP}: .*check that it was not cancelled`));
    });
});
