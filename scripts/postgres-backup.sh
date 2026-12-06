#!/bin/sh
set -eu

# Run from the repository root. The dump is created by the PostgreSQL
# container, so the host never needs the database password or pg_dump binary.
COMPOSE_ENV_FILE=${COMPOSE_ENV_FILE:-.env.saas-postgres.local}
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.yml}
BACKUP_DIR=${BACKUP_DIR:-./backups/postgres}
BACKUP_ENCRYPTION_KEY_FILE=${BACKUP_ENCRYPTION_KEY_FILE:-}

if [ ! -f "$COMPOSE_ENV_FILE" ]; then
  echo "Missing compose environment file: $COMPOSE_ENV_FILE" >&2
  exit 1
fi

if [ -z "$BACKUP_ENCRYPTION_KEY_FILE" ] || [ ! -f "$BACKUP_ENCRYPTION_KEY_FILE" ]; then
  echo "Set BACKUP_ENCRYPTION_KEY_FILE to a private key file before creating a backup." >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
umask 077
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
backup_file="$BACKUP_DIR/tdpos-postgres-$timestamp.dump.enc"
raw_file="$BACKUP_DIR/.tdpos-postgres-$timestamp.dump.raw"
trap 'rm -f "$raw_file"' EXIT HUP INT TERM

docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-acl' \
  > "$raw_file"

if [ ! -s "$raw_file" ]; then
  rm -f "$raw_file"
  echo "PostgreSQL backup is empty." >&2
  exit 1
fi

openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 \
  -pass "file:$BACKUP_ENCRYPTION_KEY_FILE" \
  -in "$raw_file" -out "$backup_file"
rm -f "$raw_file"

sha256sum "$backup_file" > "$backup_file.sha256"
chmod 600 "$backup_file" "$backup_file.sha256"
echo "Created $backup_file"
echo "Checksum $backup_file.sha256"
