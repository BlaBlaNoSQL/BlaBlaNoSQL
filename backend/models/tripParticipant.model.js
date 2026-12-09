import cassandra from "cassandra-driver";
import { cassandraClient } from "../config/cassandra.js";
import { isUuid } from "../utils/isUuid.js";

const { consistencies, Uuid } = cassandra.types;

const READ = { prepare: true, consistency: consistencies.localQuorum };
const SELECT_PASSENGER = "SELECT status FROM bookings_by_trip WHERE trip_id = ? AND user_id = ?";

/**
 * Who takes part in a trip, read in bookings_by_trip (Q16): one row per passenger and trip.
 * shortcut: separate from booking.model.js, which was locked by another PR; move this read there once it is merged
 * @param {() => import("cassandra-driver").Client | undefined} getClient Read at call time
 */
export function createTripParticipantModel(getClient) {
    return {
        /**
         * Status of a user's booking on a trip.
         * @param {string} tripId
         * @param {string} userId
         * @returns {Promise<string | null>} "pending", "confirmed" or "cancelled"; null without a booking
         */
        async findBookingStatus(tripId, userId) {
            if (!isUuid(tripId) || !isUuid(userId)) return null;
            const params = [Uuid.fromString(tripId), Uuid.fromString(userId)];
            const row = (await getClient().execute(SELECT_PASSENGER, params, READ)).first();
            return row ? row.status : null;
        },
    };
}

export const tripParticipantModel = createTripParticipantModel(() => cassandraClient);
