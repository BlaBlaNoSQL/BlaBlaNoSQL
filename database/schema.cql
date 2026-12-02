-- BlaBlaNoSQL: Cassandra schema (main database).
-- Replayable: every statement is idempotent, so the file can be loaded on an empty
-- database or loaded again on an existing one.
-- Each table serves one query of docs/bases/cassandra.md (Q1..Qn).

-- Local development runs a single node in the default datacenter ("datacenter1",
-- see CASSANDRA_LOCAL_DC in .env.example), hence a replication factor of 1.
-- Target for a real cluster: 3 replicas per datacenter (ALTER KEYSPACE, then repair).
CREATE KEYSPACE IF NOT EXISTS blablanosql
  WITH replication = {'class': 'NetworkTopologyStrategy', 'datacenter1': 1};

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
  name text,
  created_at timestamp,
  PRIMARY KEY (user_id)
) WITH compaction = {'class': 'LeveledCompactionStrategy'};

-- Q1: login by email. Also guarantees email uniqueness (INSERT ... IF NOT EXISTS).
-- Holds only what the login needs, so no second read on users.
-- email is stored normalized (trimmed, lowercase): the API normalizes it before any read or write.
-- Every write to this table is a lightweight transaction (see docs/bases/cassandra.md).
CREATE TABLE IF NOT EXISTS blablanosql.users_by_email (
  email text,
  user_id uuid,
  password_hash text,
  role text,
  PRIMARY KEY (email)
) WITH compaction = {'class': 'LeveledCompactionStrategy'};
