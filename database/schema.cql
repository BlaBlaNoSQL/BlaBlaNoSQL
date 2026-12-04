-- BlaBlaNoSQL: Cassandra schema (main database), tables only.
-- The keyspace is created by the cassandra-init service of docker-compose.yml, which also
-- grants the API account its rights on it: this script expects it to exist.
-- Replayable: every statement is idempotent, so the file can be loaded on an empty
-- keyspace or loaded again on an existing one. Run it with the admin account (see README):
-- the API account is not allowed to create tables.
-- Each table serves one query of docs/bases/cassandra.md (Q1..Qn).

-- Q2: profile by id. No password here: credentials live in users_by_email only.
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

-- Q1: login by email. Also guarantees email uniqueness (INSERT ... IF NOT EXISTS).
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

-- Columns added after the first version of a table: CREATE TABLE IF NOT EXISTS leaves an
-- existing table unchanged, so they are added here too, for databases created before.
-- status: 'active' or 'banned', read at login (docs/securite/jwt.md).
ALTER TABLE blablanosql.users_by_email ADD IF NOT EXISTS status text;
-- first_name and last_name replace name: the front sends and shows them separately.
-- name is not dropped here: replaying this script must never erase data (docs/bases/cassandra.md).
ALTER TABLE blablanosql.users ADD IF NOT EXISTS first_name text;
ALTER TABLE blablanosql.users ADD IF NOT EXISTS last_name text;
