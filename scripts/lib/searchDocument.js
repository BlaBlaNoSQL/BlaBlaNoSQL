// Search document of a trip in MongoDB trips_search, built from a row of the Cassandra trips table.

/**
 * Search copy of a trip in MongoDB (docs/bases/mongodb.md, "Un document"), built from the Cassandra row. Used by the
 * rebuild (lib/mongoReindexer.js), through which the demo trips are copied too (issue #94). updatedAt is the creation date, so that loading again writes the same
 * document; its real source is an open point of docs/bases/mongodb.md (consumer and API), to follow once settled.
 * An option left empty in Cassandra (null: the API writes `?? null` for an option not given) is left out, and so is
 * `options` when none is set: the validation accepts a missing option, never a null one.
 * @param {object} row Row of the trips table, as the driver returns it
 * @param {string} driverName First name of the driver
 */
export function toSearchDocument(row, driverName) {
    const options = Object.fromEntries(
        [
            ["pets", row.pets],
            ["smoking", row.smoking],
            ["luggage", row.luggage],
        ].filter(([, value]) => value !== null && value !== undefined),
    );
    return {
        _id: row.trip_id.toString(),
        origin: { city: row.origin_city, location: { type: "Point", coordinates: [row.origin_lon, row.origin_lat] } },
        destination: {
            city: row.destination_city,
            location: { type: "Point", coordinates: [row.destination_lon, row.destination_lat] },
        },
        departureTime: row.departure_time,
        // decimal comes back as a BigDecimal: MongoDB and the JSON answers need a number
        price: Number(row.price.toString()),
        seatsTotal: row.seats_total,
        seatsLeft: row.seats_left,
        status: row.status,
        // Rating null, as the validation allows: the rebuild replaces it with the one of user_rating
        driver: { id: row.driver_id.toString(), name: driverName, rating: null, ratingCount: 0 },
        ...(Object.keys(options).length > 0 && { options }),
        updatedAt: row.created_at,
    };
}
