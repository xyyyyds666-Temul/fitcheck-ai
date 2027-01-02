#!/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="${ENV_FILE:-$REPO_DIR/.env}"
BACKUP_DIR="${BACKUP_DIR:-$REPO_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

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

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
TMP_SQL="$BACKUP_DIR/.fitcheck-${STAMP}.sql.tmp"
TMP_GZ="$BACKUP_DIR/.fitcheck-${STAMP}.sql.gz.tmp"
OUT_FILE="$BACKUP_DIR/fitcheck-${STAMP}.sql.gz"

cleanup() {
  rm -f "$TMP_SQL" "$TMP_GZ"
}
trap cleanup EXIT

# Dump to a temp SQL file first (no pipe) so pg_dump errors are never masked by gzip.
echo "[backup] Dumping database '${POSTGRES_DB}' as user '${POSTGRES_USER}'..."
(
  cd "$REPO_DIR"
  docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    --clean --if-exists --no-owner --no-privileges
) > "$TMP_SQL"

if [ ! -s "$TMP_SQL" ]; then
  echo "[backup] ERROR: Database dump is empty; aborting without deleting old backups." >&2
  exit 1
fi

echo "[backup] Compressing dump..."
gzip -9 -c "$TMP_SQL" > "$TMP_GZ"
rm -f "$TMP_SQL"

echo "[backup] Verifying archive integrity..."
gzip -t "$TMP_GZ"
chmod 600 "$TMP_GZ"
mv "$TMP_GZ" "$OUT_FILE"
trap - EXIT

echo "[backup] Backup saved: $OUT_FILE"

echo "[backup] Pruning backups older than ${RETENTION_DAYS} days..."
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'fitcheck-*.sql.gz' -mtime +"$RETENTION_DAYS" -delete

echo "[backup] Done."
