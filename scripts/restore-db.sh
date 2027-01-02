#!/bin/sh
set -eu

if [ $# -lt 1 ]; then
  echo "Usage: $0 <backup.sql.gz> [--yes]" >&2
  exit 1
fi

RAW_BACKUP_FILE="$1"
AUTO_YES="${2:-}"

if [ ! -f "$RAW_BACKUP_FILE" ]; then
  echo "[restore] ERROR: Backup file not found: $RAW_BACKUP_FILE" >&2
  exit 1
fi

# Normalize relative path to absolute BEFORE any cd.
BACKUP_DIR_ABS="$(CDPATH= cd -- "$(dirname -- "$RAW_BACKUP_FILE")" && pwd)"
BACKUP_FILE="${BACKUP_DIR_ABS}/$(basename -- "$RAW_BACKUP_FILE")"

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="${ENV_FILE:-$REPO_DIR/.env}"

read_env_value() {
  key="$1"
  default_val="$2"
  if [ ! -f "$ENV_FILE" ]; then
    printf '%s' "$default_val"
    return
  fi
  raw="$(awk -F= -v k="$key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$ENV_FILE" | tr -d '\r')"
  raw="${raw#\"}"
  raw="${raw%\"}"
  raw="${raw#\'}"
  raw="${raw%\'}"
  if [ -n "$raw" ]; then
    printf '%s' "$raw"
  else
    printf '%s' "$default_val"
  fi
}

POSTGRES_USER="$(read_env_value POSTGRES_USER fitcheck)"
POSTGRES_DB="$(read_env_value POSTGRES_DB fitcheck)"

echo "[restore] Verifying archive integrity: $BACKUP_FILE"
gzip -t "$BACKUP_FILE"

if [ "$AUTO_YES" != "--yes" ]; then
  printf "[restore] This will OVERWRITE database '%s'. Continue? [y/N]: " "$POSTGRES_DB"
  read -r answer
  case "$answer" in
    y|Y|yes|YES) ;;
    *)
      echo "[restore] Aborted."
      exit 0
      ;;
  esac
fi

TMP_SQL="$(mktemp "${TMPDIR:-/tmp}/fitcheck-restore.XXXXXX.sql")"
WEB_STOPPED="0"

cleanup() {
  exit_code=$?
  rm -f "$TMP_SQL"
  if [ "$WEB_STOPPED" = "1" ] && [ "$exit_code" -ne 0 ]; then
    echo "[restore] ERROR (exit $exit_code): attempting to restart web service..." >&2
    (cd "$REPO_DIR" && docker compose start web) >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# Decompress first (no pipe) so gunzip errors are never masked by psql.
echo "[restore] Decompressing backup to temporary SQL file..."
gunzip -c "$BACKUP_FILE" > "$TMP_SQL"
if [ ! -s "$TMP_SQL" ]; then
  echo "[restore] ERROR: Decompressed SQL file is empty." >&2
  exit 1
fi

cd "$REPO_DIR"
echo "[restore] Stopping web service..."
docker compose stop web
WEB_STOPPED="1"

# Restore inside a single transaction (-1) so any SQL error rolls back cleanly.
echo "[restore] Restoring database '${POSTGRES_DB}' in a single transaction..."
docker compose exec -T db psql -1 -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" < "$TMP_SQL"
rm -f "$TMP_SQL"

echo "[restore] Verifying database table accessibility..."
docker compose exec -T db psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c 'SELECT count(*) FROM "User";' >/dev/null

echo "[restore] Starting web service..."
docker compose start web
WEB_STOPPED="0"

echo "[restore] Waiting for health check..."
attempt=0
while [ "$attempt" -lt 20 ]; do
  if docker compose exec -T web node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    echo "[restore] Restore complete: database verified and web service is healthy."
    exit 0
  fi
  attempt=$((attempt + 1))
  sleep 2
done

echo "[restore] WARNING: web service did not report healthy within 40s. Check 'docker compose logs web'." >&2
exit 1
