#!/bin/sh
set -eu

# Restore is intentionally explicit and destructive. Set
# CONFIRM_RESTORE=YES only after taking a fresh backup and checking the file.
COMPOSE_ENV_FILE=${COMPOSE_ENV_FILE:-.env.saas-postgres.local}
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.yml}
BACKUP_FILE=${BACKUP_FILE:-}
BACKUP_ENCRYPTION_KEY_FILE=${BACKUP_ENCRYPTION_KEY_FILE:-}

if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
  echo "Set BACKUP_FILE to an existing encrypted PostgreSQL backup." >&2
  exit 1
fi

if [ -z "$BACKUP_ENCRYPTION_KEY_FILE" ] || [ ! -f "$BACKUP_ENCRYPTION_KEY_FILE" ]; then
  echo "Set BACKUP_ENCRYPTION_KEY_FILE to decrypt the backup." >&2
  exit 1
fi

if [ "${CONFIRM_RESTORE:-}" != "YES" ]; then
  echo "Restore replaces current PostgreSQL data. Re-run with CONFIRM_RESTORE=YES after taking a fresh backup." >&2
  exit 1
fi

if [ -f "$BACKUP_FILE.sha256" ]; then
  sha256sum -c "$BACKUP_FILE.sha256"
fi

raw_restore="${BACKUP_FILE%.enc}.restore.dump"
trap 'rm -f "$raw_restore"' EXIT HUP INT TERM
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
  -pass "file:$BACKUP_ENCRYPTION_KEY_FILE" \
  -in "$BACKUP_FILE" -out "$raw_restore"

docker compose --env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres \
  sh -c 'pg_restore --clean --if-exists --exit-on-error --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < "$raw_restore"

echo "Restored $BACKUP_FILE"
