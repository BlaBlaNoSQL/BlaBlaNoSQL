// Writes the rows built by lib/openData.js into Cassandra, and the search copy of each trip into MongoDB (issue #12).
// Every row is written only if absent (IF NOT EXISTS), with the ids drawn from the source file: an import run again
// creates nothing twice and finishes an import that stopped half way (database/open-data.md).
import cassandra from "cassandra-driver";
import { runPool } from "./runPool.js";

const { consistencies, Uuid } = cassandra.types;

/** Plain writes (docs/bases/cassandra.md, "Cohérence"). */
const QUORUM = { prepare: true, consistency: consistencies.localQuorum };
/** Lightweight transactions, SERIAL like every other one of the project. */
const LWT = { ...QUORUM, serialConsistency: consistencies.serial };

// Registration (docs/bases/cassandra.md, "Inscription"): users, then users_by_email, both by lightweight transaction
const INSERT_USER =
    "INSERT INTO users (user_id, email, role, first_name, last_name, created_at) VALUES (?, ?, ?, ?, ?, ?) IF NOT EXISTS";
const INSERT_USER_BY_EMAIL =
    "INSERT INTO users_by_email (email, user_id, password_hash, role, status) VALUES (?, ?, ?, ?, 'active') IF NOT EXISTS";
// Q13 for a past trip (docs/bases/requetes.md): the passenger's row and the booking by lightweight transaction, as
// every write of their status; bookings_by_user by a plain write, with the created_at and status of bookings
const INSERT_BOOKING_BY_TRIP =
    "INSERT INTO bookings_by_trip (trip_id, user_id, booking_id, first_name, last_name, seats, status, created_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?) IF NOT EXISTS";
const INSERT_BOOKING =
    "INSERT INTO bookings (booking_id, trip_id, user_id, seats, status, created_at) VALUES (?, ?, ?, ?, ?, ?) IF NOT EXISTS";
const INSERT_BOOKING_BY_USER =
    "INSERT INTO bookings_by_user (user_id, created_at, booking_id, trip_id, seats, status) VALUES (?, ?, ?, ?, ?, ?)";

/**
 * @param {{
 *   client: { execute: Function },
 *   tripSeeder: { seed: Function },
 *   passwordHash: string,
 *   concurrency?: number,
 * }} deps Cassandra client and trip loader (lib/tripSeeder.js, which also writes the MongoDB copy); replaced in tests
 */
export function createOpenDataImporter({ client, tripSeeder, passwordHash, concurrency = 16 }) {
    /** @returns {Promise<boolean>} true when the account was created */
    async function importUser(user) {
        const id = Uuid.fromString(user.user_id);
        const created = (
            await client.execute(
                INSERT_USER,
                [id, user.email, user.role, user.first_name, user.last_name, user.created_at],
                LWT,
            )
        ).wasApplied();
        const login = await client.execute(INSERT_USER_BY_EMAIL, [user.email, id, passwordHash, user.role], LWT);
        if (!login.wasApplied() && !login.first().user_id.equals(id)) {
            throw new Error(`${user.email} is already the email of another account: generated accounts cannot use it`);
        }
        return created;
    }

    /** @returns {Promise<boolean>} true when the booking was created */
    async function importBooking(booking) {
        const tripId = Uuid.fromString(booking.trip_id);
        const userId = Uuid.fromString(booking.user_id);
        const bookingId = Uuid.fromString(booking.booking_id);
        const { seats, status, created_at: createdAt } = booking;
        await client.execute(
            INSERT_BOOKING_BY_TRIP,
            [tripId, userId, bookingId, booking.first_name, booking.last_name, seats, status, createdAt],
            LWT,
        );
        const result = await client.execute(INSERT_BOOKING, [bookingId, tripId, userId, seats, status, createdAt], LWT);
        // Already there: bookings_by_user takes the values of the row in place, as in Q13
        const row = result.wasApplied() ? { seats, status, created_at: createdAt } : result.first();
        await client.execute(
            INSERT_BOOKING_BY_USER,
            [userId, row.created_at, bookingId, tripId, row.seats, row.status],
            QUORUM,
        );
        return result.wasApplied();
    }

    async function count(items, task) {
        let created = 0;
        await runPool(items, concurrency, async (item) => {
            if (await task(item)) created += 1;
        });
        return { created, existing: items.length - created };
    }

    return {
        /**
         * Accounts first (a trip needs its driver's first name), then trips, then bookings.
         * @param {ReturnType<typeof import("./openData.js").buildImport>} rows
         */
        async run({ users, trips, bookings }) {
            const accounts = await count(users, importUser);
            const loaded = await tripSeeder.seed(trips, { concurrency });
            const booked = await count(bookings, importBooking);
            return { users: accounts, trips: loaded, bookings: booked };
        },
    };
}
