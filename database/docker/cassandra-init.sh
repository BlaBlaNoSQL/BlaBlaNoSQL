#!/bin/sh
# One-shot setup run by the cassandra-init service of docker-compose.yml, after Cassandra is up.
# Idempotent: safe to run on every `docker compose up`.
#   1. creates the admin superuser and disables the default cassandra/cassandra superuser;
#   2. creates the application keyspace (local replication only, the tables come from the .cql scripts);
#   3. creates the application role, allowed to read and write that keyspace and nothing else.
# Passwords come from .env and must not contain a single quote (they are written inside CQL strings).
set -eu

HOST=cassandra
: "${CASSANDRA_ADMIN_USER:?}" "${CASSANDRA_ADMIN_PASSWORD:?}" "${CASSANDRA_USER:?}" "${CASSANDRA_PASSWORD:?}"
: "${CASSANDRA_KEYSPACE:?}" "${CASSANDRA_LOCAL_DC:?}"

for value in "$CASSANDRA_ADMIN_PASSWORD" "$CASSANDRA_PASSWORD"; do
    case "$value" in *"'"*) echo "Cassandra passwords must not contain a single quote." >&2; exit 1 ;; esac
done

as_admin() { cqlsh "$HOST" -u "$CASSANDRA_ADMIN_USER" -p "$CASSANDRA_ADMIN_PASSWORD" -e "$1"; }
as_default() { cqlsh "$HOST" -u cassandra -p cassandra -e "$1"; }
probe='SELECT release_version FROM system.local'

# Cassandra creates its default superuser a few seconds after the first start: wait for one of the two logins.
attempt=0
until as_admin "$probe" > /dev/null 2>&1 || as_default "$probe" > /dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 60 ]; then
        echo "Cassandra did not accept any login after 5 minutes." >&2
        exit 1
    fi
    sleep 5
done

if ! as_admin "$probe" > /dev/null 2>&1; then
    echo "Creating the admin superuser and disabling the default one."
    as_default "CREATE ROLE IF NOT EXISTS $CASSANDRA_ADMIN_USER WITH SUPERUSER = true AND LOGIN = true AND PASSWORD = '$CASSANDRA_ADMIN_PASSWORD';"
    default_password=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
    as_admin "ALTER ROLE cassandra WITH SUPERUSER = false AND LOGIN = false AND PASSWORD = '$default_password';"
fi

as_admin "CREATE KEYSPACE IF NOT EXISTS $CASSANDRA_KEYSPACE WITH replication = {'class': 'NetworkTopologyStrategy', '$CASSANDRA_LOCAL_DC': 1};"
as_admin "CREATE ROLE IF NOT EXISTS $CASSANDRA_USER WITH LOGIN = true AND PASSWORD = '$CASSANDRA_PASSWORD';"
# Keeps the role in line with .env when its password changed there. Only when needed: Cassandra refuses two password
# changes of the same role within 5 seconds.
if ! cqlsh "$HOST" -u "$CASSANDRA_USER" -p "$CASSANDRA_PASSWORD" -e "$probe" > /dev/null 2>&1; then
    as_admin "ALTER ROLE $CASSANDRA_USER WITH PASSWORD = '$CASSANDRA_PASSWORD';"
fi
as_admin "GRANT SELECT ON KEYSPACE $CASSANDRA_KEYSPACE TO $CASSANDRA_USER;"
as_admin "GRANT MODIFY ON KEYSPACE $CASSANDRA_KEYSPACE TO $CASSANDRA_USER;"
echo "Cassandra security setup done."
