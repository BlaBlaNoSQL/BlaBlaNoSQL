-- BlaBlaNoSQL: Cassandra schema (main database), tables only.
-- The keyspace is created by the cassandra-init service of docker-compose.yml, which also
-- grants the API account its rights on it: this script expects it to exist.
-- Replayable: every statement is idempotent, so the file can be loaded on an empty
-- keyspace or loaded again on an existing one. Run it with the admin account (see README):
-- the API account is not allowed to create tables.
-- Query numbers (Qn) are those of docs/bases/requetes.md, the single numbering of the project.

-- Q3: profile by id. No password here: credentials live in users_by_email only.
-- role is a display copy; users_by_email holds the authoritative one.
-- pending_email is set only while an email change is in progress, so that users always
-- knows every users_by_email row of the account.
-- Every write to this table is a lightweight transaction (see docs/bases/cassandra.md).
CREATE TABLE IF NOT EXISTS blablanosql.users (
  user_id uuid,
  email text,
  pending_email text,
  role text,
  first_name text,
  last_name text,
  created_at timestamp,
  PRIMARY KEY (user_id)
) WITH compaction = {'class': 'LeveledCompactionStrategy'};

-- Q2: login by email. Also guarantees email uniqueness at registration (Q1, INSERT ... IF NOT EXISTS).
-- Holds only what the login needs (credentials, role, status), so no second read on users.
-- email is stored normalized (trimmed, lowercase): the API normalizes it before any read or write.
-- Every write to this table is a lightweight transaction (see docs/bases/cassandra.md).
CREATE TABLE IF NOT EXISTS blablanosql.users_by_email (
  email text,
  user_id uuid,
  password_hash text,
  role text,
  status text,
  PRIMARY KEY (email)
) WITH compaction = {'class': 'LeveledCompactionStrategy'};

-- Q7: trip detail. Reference row of a trip, and of its remaining seats.
-- After creation, every write to this table is a lightweight transaction (seats_left and status
-- are read by the booking condition) (docs/bases/cassandra.md, "Trajets et réservations").
-- origin_key / destination_key: normalized city names, to find the trips_by_route_date row.
CREATE TABLE IF NOT EXISTS blablanosql.trips (
  trip_id uuid,
  driver_id uuid,
  origin_city text,
  origin_key text,
  origin_lat double,
  origin_lon double,
  destination_city text,
  destination_key text,
  destination_lat double,
  destination_lon double,
  departure_time timestamp,
  price decimal,
  seats_total int,
  seats_left int,
  status text,
  version int,
  pets boolean,
  smoking boolean,
  luggage text,
  created_at timestamp,
  PRIMARY KEY (trip_id)
) WITH compaction = {'class': 'LeveledCompactionStrategy'};

-- Q10: search by departure city, arrival city and day (fallback when MongoDB is down).
-- day is the departure date in Europe/Paris time. seats_left is a display copy.
CREATE TABLE IF NOT EXISTS blablanosql.trips_by_route_date (
  origin_key text,
  destination_key text,
  day date,
  departure_time timestamp,
  trip_id uuid,
  origin_city text,
  destination_city text,
  driver_id uuid,
  price decimal,
  seats_left int,
  PRIMARY KEY ((origin_key, destination_key, day), departure_time, trip_id)
) WITH CLUSTERING ORDER BY (departure_time ASC, trip_id ASC);

-- Q9: trips published by a driver, most recent first.
CREATE TABLE IF NOT EXISTS blablanosql.trips_by_driver (
  driver_id uuid,
  departure_time timestamp,
  trip_id uuid,
  origin_city text,
  destination_city text,
  price decimal,
  seats_total int,
  seats_left int,
  status text,
  PRIMARY KEY (driver_id, departure_time, trip_id)
) WITH CLUSTERING ORDER BY (departure_time DESC, trip_id ASC);

-- Q14: a booking by its id (cancel). status ('confirmed', 'cancelled') is only changed by a
-- lightweight transaction.
CREATE TABLE IF NOT EXISTS blablanosql.bookings (
  booking_id uuid,
  trip_id uuid,
  user_id uuid,
  seats int,
  status text,
  created_at timestamp,
  PRIMARY KEY (booking_id)
) WITH compaction = {'class': 'LeveledCompactionStrategy'};

-- Q16: passengers of a trip. One row per passenger and trip: Q13 claims it with IF NOT EXISTS,
-- so a passenger cannot hold two bookings on the same trip. status ('pending', 'confirmed',
-- 'cancelled') is only changed by a lightweight transaction.
CREATE TABLE IF NOT EXISTS blablanosql.bookings_by_trip (
  trip_id uuid,
  user_id uuid,
  booking_id uuid,
  first_name text,
  last_name text,
  seats int,
  status text,
  created_at timestamp,
  PRIMARY KEY (trip_id, user_id)
);

-- Q15: bookings of a passenger, most recent first. Trip details are read from trips.
CREATE TABLE IF NOT EXISTS blablanosql.bookings_by_user (
  user_id uuid,
  created_at timestamp,
  booking_id uuid,
  trip_id uuid,
  seats int,
  status text,
  PRIMARY KEY (user_id, created_at, booking_id)
) WITH CLUSTERING ORDER BY (created_at DESC, booking_id ASC);

-- Q20 (write) and Q22 (replay by time range): position history of a trip, the reference
-- copy of the live position kept in Redis. day is the UTC date of ts: it bounds each partition
-- to one day of one trip. ts ASC: the replay, the main read, follows the clustering order.
-- Rows are only inserted, never read before a write nor updated: a point sent twice (same ts)
-- overwrites itself. Written and read at ONE (docs/bases/cassandra.md).
-- No TTL: the history is kept. TimeWindowCompactionStrategy suits a time series written once.
CREATE TABLE IF NOT EXISTS blablanosql.positions_by_trip (
  trip_id uuid,
  day date,
  ts timestamp,
  lat double,
  lon double,
  speed double,
  PRIMARY KEY ((trip_id, day), ts)
) WITH CLUSTERING ORDER BY (ts ASC)
  AND compaction = {'class': 'TimeWindowCompactionStrategy', 'compaction_window_unit': 'DAYS', 'compaction_window_size': 1};

-- Q17: reviews of a trip. One review per author, target and trip: Q17 claims the row with
-- IF NOT EXISTS, so an author cannot rate the same person twice for the same trip.
-- author_role: 'driver' or 'passenger', the role of the author on this trip.
CREATE TABLE IF NOT EXISTS blablanosql.reviews_by_trip (
  trip_id uuid,
  author_id uuid,
  target_id uuid,
  review_id uuid,
  author_role text,
  rating int,
  comment text,
  created_at timestamp,
  PRIMARY KEY (trip_id, author_id, target_id)
);

-- Q18: reviews received by a user, most recent first. A plain write, idempotent: written
-- after the claim of Q17 succeeded.
CREATE TABLE IF NOT EXISTS blablanosql.reviews_by_user (
  target_user_id uuid,
  created_at timestamp,
  review_id uuid,
  trip_id uuid,
  author_id uuid,
  author_role text,
  rating int,
  comment text,
  PRIMARY KEY (target_user_id, created_at, review_id)
) WITH CLUSTERING ORDER BY (created_at DESC, review_id ASC);

-- Q19: average rating of a user in one role (driver or passenger: a rating received as a passenger
-- must not lower the driver rating shown in search). Counters, incremented without a prior read.
-- An increment is not idempotent: it is never sent twice (it would count twice). A counter cannot be set
-- to a value: a drift is fixed by adding the gap (docs/bases/cassandra.md, issue #122).
CREATE TABLE IF NOT EXISTS blablanosql.user_rating (
  user_id uuid,
  role text,
  rating_sum counter,
  rating_count counter,
  PRIMARY KEY (user_id, role)
);

-- Columns added after the first version of a table: CREATE TABLE IF NOT EXISTS leaves an
-- existing table unchanged, so they are added here too, for databases created before.
-- status: 'active' or 'banned', read at login (docs/securite/jwt.md).
ALTER TABLE blablanosql.users_by_email ADD IF NOT EXISTS status text;
-- first_name and last_name replace name: the front sends and shows them separately.
-- name is not dropped here: replaying this script must never erase data (docs/bases/cassandra.md).
ALTER TABLE blablanosql.users ADD IF NOT EXISTS first_name text;
ALTER TABLE blablanosql.users ADD IF NOT EXISTS last_name text;
-- version: 1 at creation, raised by 1 by every lightweight transaction on the trip (Q8, Q13, Q14).
-- The trip events carry it so that the consumer applies them in the order of the writes (docs/bases/redis.md).
ALTER TABLE blablanosql.trips ADD IF NOT EXISTS version int;
