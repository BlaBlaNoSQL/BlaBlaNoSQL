-- BlaBlaNoSQL: demo accounts, one per role, plus a banned account and two more drivers
-- (docs/bases/cassandra.md, "Données de démo").
-- Generated data: no real person, emails on the reserved example.test domain.
-- Passwords are documented demo values, hashed with bcrypt (cost 12) as in production (docs/securite/jwt.md).
-- Replayable: every write is a lightweight transaction on a fixed id (IF NOT EXISTS, or IF first_name = null),
-- so loading it again changes nothing.
-- Demo accounts created before first_name / last_name existed get them by the UPDATE ... IF first_name = null.
-- Follows the registration order of docs/bases/cassandra.md: users first, then users_by_email.
-- Requires database/schema.cql to be loaded first.

CONSISTENCY LOCAL_QUORUM;
SERIAL CONSISTENCY SERIAL;

-- passager
INSERT INTO blablanosql.users (user_id, email, role, first_name, last_name, created_at)
VALUES (d0000000-0000-4000-8000-000000000001, 'passager@example.test', 'passager', 'Camille', 'Passager', '2026-12-01T09:00:00Z')
IF NOT EXISTS;
UPDATE blablanosql.users SET first_name = 'Camille', last_name = 'Passager'
WHERE user_id = d0000000-0000-4000-8000-000000000001
IF first_name = null;
INSERT INTO blablanosql.users_by_email (email, user_id, password_hash, role, status)
VALUES ('passager@example.test', d0000000-0000-4000-8000-000000000001,
        '$2b$12$iOwIDAsO3Xh5sVhjCIU1UOkuLjRWSLyaPZKV29fQRljodWHXoJalS', 'passager', 'active')
IF NOT EXISTS;

-- conducteur
INSERT INTO blablanosql.users (user_id, email, role, first_name, last_name, created_at)
VALUES (d0000000-0000-4000-8000-000000000002, 'conducteur@example.test', 'conducteur', 'Dominique', 'Conducteur', '2026-12-01T09:00:00Z')
IF NOT EXISTS;
UPDATE blablanosql.users SET first_name = 'Dominique', last_name = 'Conducteur'
WHERE user_id = d0000000-0000-4000-8000-000000000002
IF first_name = null;
INSERT INTO blablanosql.users_by_email (email, user_id, password_hash, role, status)
VALUES ('conducteur@example.test', d0000000-0000-4000-8000-000000000002,
        '$2b$12$NyF4K/32bPRWQhWulfSI.uSiWdY6QvECjO.6juD2C2npWpae5oJcq', 'conducteur', 'active')
IF NOT EXISTS;

-- admin (never created by registration: only by this script)
INSERT INTO blablanosql.users (user_id, email, role, first_name, last_name, created_at)
VALUES (d0000000-0000-4000-8000-000000000003, 'admin@example.test', 'admin', 'Alex', 'Admin', '2026-12-01T09:00:00Z')
IF NOT EXISTS;
UPDATE blablanosql.users SET first_name = 'Alex', last_name = 'Admin'
WHERE user_id = d0000000-0000-4000-8000-000000000003
IF first_name = null;
INSERT INTO blablanosql.users_by_email (email, user_id, password_hash, role, status)
VALUES ('admin@example.test', d0000000-0000-4000-8000-000000000003,
        '$2b$12$yK0atIk6LZUrM/04AaX19uStX5X7Wg1ra76lkHYwRb8V7kUf39iUO', 'admin', 'active')
IF NOT EXISTS;

-- banned passager: the right password must still give 403 at login
INSERT INTO blablanosql.users (user_id, email, role, first_name, last_name, created_at)
VALUES (d0000000-0000-4000-8000-000000000004, 'banni@example.test', 'passager', 'Sacha', 'Banni', '2026-12-01T09:00:00Z')
IF NOT EXISTS;
UPDATE blablanosql.users SET first_name = 'Sacha', last_name = 'Banni'
WHERE user_id = d0000000-0000-4000-8000-000000000004
IF first_name = null;
INSERT INTO blablanosql.users_by_email (email, user_id, password_hash, role, status)
VALUES ('banni@example.test', d0000000-0000-4000-8000-000000000004,
        '$2b$12$JdXFRR0qodezt3kJjgfwbenCfIZ4ufp5T6At.Wk5zu3gl8Nw8t5nm', 'passager', 'banned')
IF NOT EXISTS;

-- two more drivers, so that the demo trips (scripts/seed-trips.js) do not all have the same driver
INSERT INTO blablanosql.users (user_id, email, role, first_name, last_name, created_at)
VALUES (d0000000-0000-4000-8000-000000000005, 'charlie@example.test', 'conducteur', 'Charlie', 'Covoit', '2026-12-01T09:00:00Z')
IF NOT EXISTS;
INSERT INTO blablanosql.users_by_email (email, user_id, password_hash, role, status)
VALUES ('charlie@example.test', d0000000-0000-4000-8000-000000000005,
        '$2b$12$OXHQ6rMwEgcByxFUPaG2d.XH81AOfir9hck6smBi7oeMmwtq.Ekju', 'conducteur', 'active')
IF NOT EXISTS;

INSERT INTO blablanosql.users (user_id, email, role, first_name, last_name, created_at)
VALUES (d0000000-0000-4000-8000-000000000006, 'morgan@example.test', 'conducteur', 'Morgan', 'Trajet', '2026-12-01T09:00:00Z')
IF NOT EXISTS;
INSERT INTO blablanosql.users_by_email (email, user_id, password_hash, role, status)
VALUES ('morgan@example.test', d0000000-0000-4000-8000-000000000006,
        '$2b$12$TQVUZ4D5JF/DZRoErtjVH.ODaWq2UrzlldJzufCu.71l3zcgnocXS', 'conducteur', 'active')
IF NOT EXISTS;
