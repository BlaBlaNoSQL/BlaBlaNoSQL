// shortcut: in-memory mock data so routes can be built before the Cassandra tables exist; replace with CQL queries in v0.3
const trips = [
    {
        id: "11111111-1111-4111-8111-111111111111",
        driverId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        from: "Limoges",
        to: "Bordeaux",
        departureAt: "2026-12-15T08:00:00.000Z",
        price: 18,
        seatsTotal: 3,
        seatsLeft: 2,
    },
    {
        id: "22222222-2222-4222-8222-222222222222",
        driverId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        from: "Limoges",
        to: "Paris",
        departureAt: "2026-12-16T06:30:00.000Z",
        price: 35,
        seatsTotal: 4,
        seatsLeft: 0,
    },
];

export const tripModel = {
    /** @returns {Promise<object[]>} */
    async findAll() {
        return structuredClone(trips);
    },

    /** @returns {Promise<object | null>} The trip, or null if the id is unknown */
    async findById(id) {
        const trip = trips.find((t) => t.id === id);
        return trip ? structuredClone(trip) : null;
    },
};
