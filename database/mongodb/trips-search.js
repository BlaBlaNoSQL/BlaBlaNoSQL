// BlaBlaNoSQL: MongoDB trips_search collection (search copy of the trips), with its validation and its four indexes.
// Replayable: creates the collection on an empty database, or brings the validation and the indexes of an existing one
// in line with this file. Run it again after any change here.
// Run it with the root account (see docs/bases/mongodb.md): changing a validation needs rights the API account lacks.
// Document model, validation rules and the query each index serves: docs/bases/mongodb.md.
// The replica set itself is initiated by the healthcheck of the mongodb service (database/docker/mongo-healthcheck.js).

const name = process.env.MONGODB_DB;
if (!name) {
    throw new Error("MONGODB_DB must be set (it comes from .env through docker-compose.yml)");
}

const database = db.getSiblingDB(name);
const collectionName = "trips_search";

const uuid = {
    bsonType: "string",
    pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
};
const shortText = { bsonType: "string", minLength: 1, maxLength: 100 };
const wholeNumber = (minimum) => ({ bsonType: "number", minimum, multipleOf: 1 });

// GeoJSON point, [longitude, latitude]: the only shape the 2dsphere index accepts.
const point = {
    bsonType: "object",
    required: ["type", "coordinates"],
    additionalProperties: false,
    properties: {
        type: { enum: ["Point"] },
        coordinates: {
            bsonType: "array",
            minItems: 2,
            maxItems: 2,
            items: [
                { bsonType: "number", minimum: -180, maximum: 180 },
                { bsonType: "number", minimum: -90, maximum: 90 },
            ],
        },
    },
};

const place = {
    bsonType: "object",
    required: ["city", "location"],
    additionalProperties: false,
    properties: { city: shortText, location: point },
};

// Unknown fields are refused everywhere: a misspelt field (seats_left instead of seatsLeft) would otherwise be stored
// silently and never match a query. A new field is added here first, then this script is run again.
const tripSchema = {
    bsonType: "object",
    required: [
        "_id",
        "origin",
        "destination",
        "departureTime",
        "price",
        "seatsTotal",
        "seatsLeft",
        "status",
        "driver",
        "updatedAt",
    ],
    additionalProperties: false,
    properties: {
        _id: uuid,
        origin: place,
        destination: place,
        departureTime: { bsonType: "date" },
        price: { bsonType: "number", minimum: 0 },
        seatsTotal: wholeNumber(1),
        seatsLeft: wholeNumber(0),
        // "deleted" for a deleted trip: its copy is kept so that a late event cannot bring it back.
        status: { bsonType: "string", minLength: 1, maxLength: 30 },
        // Version of the trip in Cassandra (trips.version): the consumer ignores an event with a smaller one.
        // Optional: a copy without it, written before the field existed, counts as 0.
        version: wholeNumber(0),
        driver: {
            bsonType: "object",
            required: ["id", "name", "rating", "ratingCount"],
            additionalProperties: false,
            properties: {
                id: uuid,
                name: shortText,
                // null while the driver has no review yet.
                rating: { bsonType: ["number", "null"], minimum: 0, maximum: 5 },
                ratingCount: wholeNumber(0),
            },
        },
        options: {
            bsonType: "object",
            additionalProperties: false,
            properties: {
                pets: { bsonType: "bool" },
                smoking: { bsonType: "bool" },
                luggage: shortText,
            },
        },
        updatedAt: { bsonType: "date" },
    },
};

const validation = {
    // $jsonSchema cannot compare two fields: the seat count rule is an $expr next to it.
    validator: { $jsonSchema: tripSchema, $expr: { $lte: ["$seatsLeft", "$seatsTotal"] } },
    validationLevel: "strict",
    validationAction: "error",
};

if (database.getCollectionInfos({ name: collectionName }).length === 0) {
    database.createCollection(collectionName, validation);
    print(`Created ${name}.${collectionName}.`);
} else {
    database.runCommand({ collMod: collectionName, ...validation });
    print(`Validation of ${name}.${collectionName} updated.`);
}

// Cities are compared in French, case, accents, spaces and punctuation ignored: "saint etienne" finds "Saint-Étienne".
// Q11 queries with the same collation (CITY_COLLATION, backend/models/tripSearchQuery.model.js), or the index is not
// used for the cities.
const cityCollation = { locale: "fr", strength: 1, alternate: "shifted" };

// createIndex does nothing when the same index already exists. An index whose name is kept but whose keys or
// collation change would fail: it is dropped first, then created again (the search is slower meanwhile).
const indexes = [
    { name: "origin_location_2dsphere", key: { "origin.location": "2dsphere" } },
    {
        name: "route_departure_price",
        key: { "origin.city": 1, "destination.city": 1, departureTime: 1, price: 1 },
        collation: cityCollation,
    },
    { name: "departure_seats", key: { departureTime: 1, seatsLeft: 1 } },
    { name: "driver_id", key: { "driver.id": 1 } },
];

const collection = database.getCollection(collectionName);
const sameCollation = (existing, wanted) =>
    wanted === undefined
        ? existing === undefined
        : existing !== undefined &&
          Object.entries(wanted).every(([option, value]) => existing[option] === value);
for (const index of indexes) {
    const existing = collection.getIndexes().find((other) => other.name === index.name);
    if (
        existing &&
        (JSON.stringify(existing.key) !== JSON.stringify(index.key) || !sameCollation(existing.collation, index.collation))
    ) {
        collection.dropIndex(index.name);
        print(`Index ${index.name} dropped: its keys or collation changed.`);
    }
    const options = index.collation ? { name: index.name, collation: index.collation } : { name: index.name };
    collection.createIndex(index.key, options);
}

print(`Indexes of ${name}.${collectionName}: ${collection.getIndexes().map((index) => index.name).join(", ")}.`);
