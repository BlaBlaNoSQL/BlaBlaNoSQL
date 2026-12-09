// BlaBlaNoSQL: checks the trips_search collection set up by trips-search.js.
//   1. the four indexes exist, with the expected keys (and the French collation of route_departure_price);
//   2. a valid trip (with or without version, deleted or not) is accepted and each kind of invalid trip is refused by
//      the validation.
// Writes nothing: every insert runs inside a transaction that is always aborted.
// Exit code 0 when every check passes, 1 otherwise. How to run it: docs/bases/mongodb.md.

const name = process.env.MONGODB_DB;
if (!name) {
    throw new Error("MONGODB_DB must be set (it comes from .env through docker-compose.yml)");
}

const collectionName = "trips_search";
const collection = db.getSiblingDB(name).getCollection(collectionName);
const documentValidationFailure = 121;
let failures = 0;

function report(passed, label) {
    print(`${passed ? "OK  " : "FAIL"} ${label}`);
    if (!passed) {
        failures += 1;
    }
}

// 1. Indexes
const cityCollation = { locale: "fr", strength: 1, alternate: "shifted" };
const expectedIndexes = {
    origin_location_2dsphere: { key: { "origin.location": "2dsphere" } },
    route_departure_price: {
        key: { "origin.city": 1, "destination.city": 1, departureTime: 1, price: 1 },
        collation: cityCollation,
    },
    departure_seats: { key: { departureTime: 1, seatsLeft: 1 } },
    driver_id: { key: { "driver.id": 1 } },
};
const actualIndexes = Object.fromEntries(collection.getIndexes().map((index) => [index.name, index]));
for (const [indexName, { key, collation }] of Object.entries(expectedIndexes)) {
    const actual = actualIndexes[indexName];
    const keyOk = actual !== undefined && JSON.stringify(actual.key) === JSON.stringify(key);
    // MongoDB adds the defaults of the locale to a collation: only the options set by trips-search.js are compared
    const collationOk =
        collation === undefined
            ? actual?.collation === undefined
            : actual?.collation !== undefined &&
              Object.entries(collation).every(([option, value]) => actual.collation[option] === value);
    report(
        keyOk && collationOk,
        `index ${indexName} ${JSON.stringify(key)}${collation ? ` collation ${JSON.stringify(collation)}` : ""}`,
    );
}

// 2. Validation
function insertAndRollBack(document) {
    const session = db.getMongo().startSession();
    session.startTransaction();
    try {
        session.getDatabase(name).getCollection(collectionName).insertOne(document);
        return null;
    } catch (error) {
        return error;
    } finally {
        session.abortTransaction();
        session.endSession();
    }
}

function validTrip() {
    return {
        _id: "6f1c2b9e-8a4d-4c1e-9f3a-2b7d5e8c1a40",
        origin: { city: "Limoges", location: { type: "Point", coordinates: [1.2611, 45.8336] } },
        destination: { city: "Bordeaux", location: { type: "Point", coordinates: [-0.5792, 44.8378] } },
        departureTime: new Date("2026-12-18T17:30:00Z"),
        price: 18.5,
        seatsTotal: 3,
        seatsLeft: 2,
        status: "planned",
        version: 3,
        driver: { id: "0b8e4f6a-3c2d-4e1f-8a7b-9c5d6e2f1a3b", name: "Camille", rating: 4.8, ratingCount: 37 },
        options: { pets: false, smoking: false, luggage: "medium" },
        updatedAt: new Date("2026-11-27T10:12:00Z"),
    };
}

function withChange(change) {
    const trip = validTrip();
    change(trip);
    return trip;
}

const accepted = insertAndRollBack(validTrip());
report(accepted === null, `valid trip accepted${accepted ? `: ${accepted.message}` : ""}`);

const newDriver = insertAndRollBack(
    withChange((trip) => {
        trip.driver.rating = null;
        trip.driver.ratingCount = 0;
        delete trip.options;
    }),
);
report(newDriver === null, `trip of a driver without review, no options, accepted${newDriver ? `: ${newDriver.message}` : ""}`);

const withoutVersion = insertAndRollBack(withChange((trip) => delete trip.version));
report(withoutVersion === null, `trip without version accepted${withoutVersion ? `: ${withoutVersion.message}` : ""}`);

const deletedTrip = insertAndRollBack(withChange((trip) => (trip.status = "deleted")));
report(deletedTrip === null, `deleted trip accepted${deletedTrip ? `: ${deletedTrip.message}` : ""}`);

const invalidTrips = {
    "missing departureTime": (trip) => delete trip.departureTime,
    "departureTime as a string": (trip) => (trip.departureTime = "2026-12-18T17:30:00Z"),
    "price as a string": (trip) => (trip.price = "18.5"),
    "negative price": (trip) => (trip.price = -1),
    "seatsLeft greater than seatsTotal": (trip) => (trip.seatsLeft = 4),
    "seatsLeft not a whole number": (trip) => (trip.seatsLeft = 1.5),
    "unknown field seats_left": (trip) => (trip.seats_left = 2),
    "_id not a uuid": (trip) => (trip._id = "trip-1"),
    "latitude out of range": (trip) => (trip.origin.location.coordinates = [1.2611, 95]),
    "location not a GeoJSON point": (trip) => (trip.origin.location = { lat: 45.8336, lon: 1.2611 }),
    "rating above 5": (trip) => (trip.driver.rating = 6),
    "missing driver id": (trip) => delete trip.driver.id,
    "negative version": (trip) => (trip.version = -1),
    "version not a whole number": (trip) => (trip.version = 1.5),
    "version as a string": (trip) => (trip.version = "3"),
};
for (const [label, change] of Object.entries(invalidTrips)) {
    const error = insertAndRollBack(withChange(change));
    report(error !== null && error.code === documentValidationFailure, `refused: ${label}`);
}

print(failures === 0 ? "All checks passed." : `${failures} check(s) failed.`);
quit(failures === 0 ? 0 : 1);
