#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# n8n backup: workflows + credentials (still ENCRYPTED) + database, kept 14 days.
#
# Install (as root on the VPS):
#   install -m 700 n8n-backup.sh /usr/local/bin/n8n-backup.sh
#   DRY_RUN=1 /usr/local/bin/n8n-backup.sh      # shows what it would do, changes nothing
#   /usr/local/bin/n8n-backup.sh                 # first real backup
#   echo '15 3 * * * root /usr/local/bin/n8n-backup.sh >> /var/log/n8n-backup.log 2>&1' > /etc/cron.d/n8n-backup
#
# What it does
#   1. Finds n8n (Docker container running the n8nio/n8n image, or a native install)
#   2. n8n CLI export of all workflows and credentials (credentials stay encrypted)
#   3. Database copy: pg_dump for Postgres, or a consistent SQLite copy
#   4. One .tar.gz per run in $BACKUP_DIR (mode 600, root only)
#   5. Deletes ONLY its own archives (n8n-backup-*.tar.gz) older than $KEEP_DAYS days
#   6. Optional: copies the archive off-server with rclone ($RCLONE_REMOTE)
#
# IMPORTANT: credentials can only be restored with the same N8N_ENCRYPTION_KEY.
# Store that key in your password manager, NOT next to the backups.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/n8n}"
KEEP_DAYS="${KEEP_DAYS:-14}"
N8N_CONTAINER="${N8N_CONTAINER:-}"        # auto-detected if empty
PG_CONTAINER="${PG_CONTAINER:-}"          # auto-detected if empty (Postgres only)
RCLONE_REMOTE="${RCLONE_REMOTE:-}"        # e.g. "gdrive:n8n-backups" (optional)
DRY_RUN="${DRY_RUN:-0}"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
WORK="$(mktemp -d /tmp/n8n-backup.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
log() { echo "[$(date -u +%FT%TZ)] $*"; }
run() { if [ "$DRY_RUN" = "1" ]; then echo "  (dry-run) $*"; else "$@"; fi; }

# ── 1. Locate n8n ────────────────────────────────────────────────────────────
MODE=""
if command -v docker >/dev/null 2>&1; then
  if [ -z "$N8N_CONTAINER" ]; then
    N8N_CONTAINER="$(docker ps --format '{{.Names}} {{.Image}}' | awk '$2 ~ /n8nio\/n8n|n8n-io\/n8n|docker.n8n.io\/n8nio\/n8n/ {print $1; exit}')"
  fi
  [ -n "$N8N_CONTAINER" ] && MODE="docker"
fi
if [ -z "$MODE" ] && command -v n8n >/dev/null 2>&1; then MODE="native"; fi
if [ -z "$MODE" ]; then log "ERROR: could not find n8n (no running n8n container, no n8n binary). Set N8N_CONTAINER."; exit 1; fi
log "n8n found: mode=$MODE ${N8N_CONTAINER:+container=$N8N_CONTAINER}"

n8n_cli() { if [ "$MODE" = "docker" ]; then docker exec -u node "$N8N_CONTAINER" n8n "$@"; else n8n "$@"; fi; }
n8n_env() { if [ "$MODE" = "docker" ]; then docker exec "$N8N_CONTAINER" printenv "$1" 2>/dev/null || true; else printenv "$1" || true; fi; }

# ── 2. Logical export (workflows + encrypted credentials) ────────────────────
EXP_IN="/tmp/n8n-export-$STAMP"   # path inside the container (or host for native)
log "exporting workflows and credentials (credentials remain encrypted)"
if [ "$MODE" = "docker" ]; then run docker exec -u node "$N8N_CONTAINER" mkdir -p "$EXP_IN/workflows" "$EXP_IN/credentials"; else run mkdir -p "$EXP_IN/workflows" "$EXP_IN/credentials"; fi
run n8n_cli export:workflow --all --backup --output="$EXP_IN/workflows/"
run n8n_cli export:credentials --all --backup --output="$EXP_IN/credentials/"
if [ "$MODE" = "docker" ]; then
  run docker cp "$N8N_CONTAINER:$EXP_IN" "$WORK/export"
  run docker exec -u node "$N8N_CONTAINER" rm -rf "$EXP_IN"
else
  run mv "$EXP_IN" "$WORK/export"
fi

# ── 3. Database ──────────────────────────────────────────────────────────────
DB_TYPE="$(n8n_env DB_TYPE)"; DB_TYPE="${DB_TYPE:-sqlite}"
log "database type: $DB_TYPE"
if [ "$DB_TYPE" = "postgresdb" ]; then
  DB_NAME="$(n8n_env DB_POSTGRESDB_DATABASE)"; DB_USER="$(n8n_env DB_POSTGRESDB_USER)"
  if [ -z "$PG_CONTAINER" ] && command -v docker >/dev/null 2>&1; then
    PG_CONTAINER="$(docker ps --format '{{.Names}} {{.Image}}' | awk '$2 ~ /postgres/ {print $1; exit}')"
  fi
  if [ -n "$PG_CONTAINER" ]; then
    run sh -c "docker exec '$PG_CONTAINER' pg_dump -U '${DB_USER:-n8n}' -Fc '${DB_NAME:-n8n}' > '$WORK/database.pgdump'"
  else
    run sh -c "pg_dump -U '${DB_USER:-n8n}' -Fc '${DB_NAME:-n8n}' > '$WORK/database.pgdump'"
  fi
else
  # SQLite: use the CLI's VACUUM INTO when sqlite3 exists in the container, else copy the file (n8n keeps it consistent between writes)
  SRC="/home/node/.n8n/database.sqlite"
  if [ "$MODE" = "docker" ]; then
    if docker exec "$N8N_CONTAINER" sh -c 'command -v sqlite3' >/dev/null 2>&1; then
      run docker exec -u node "$N8N_CONTAINER" sqlite3 "$SRC" "VACUUM INTO '/tmp/db-$STAMP.sqlite'"
      run docker cp "$N8N_CONTAINER:/tmp/db-$STAMP.sqlite" "$WORK/database.sqlite"
      run docker exec -u node "$N8N_CONTAINER" rm -f "/tmp/db-$STAMP.sqlite"
    else
      run docker cp "$N8N_CONTAINER:$SRC" "$WORK/database.sqlite"
    fi
  else
    SRC="${N8N_USER_FOLDER:-$HOME}/.n8n/database.sqlite"
    if command -v sqlite3 >/dev/null 2>&1; then run sqlite3 "$SRC" "VACUUM INTO '$WORK/database.sqlite'"; else run cp "$SRC" "$WORK/database.sqlite"; fi
  fi
fi

# ── 4. Archive (root-only permissions) ───────────────────────────────────────
run mkdir -p "$BACKUP_DIR"
run chmod 700 "$BACKUP_DIR"
ARCHIVE="$BACKUP_DIR/n8n-backup-$STAMP.tar.gz"
run tar -C "$WORK" -czf "$ARCHIVE" .
run chmod 600 "$ARCHIVE"
[ "$DRY_RUN" = "1" ] || log "archive: $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1))"

# ── 5. Retention: delete ONLY our own archives older than KEEP_DAYS ──────────
log "removing n8n-backup-*.tar.gz older than $KEEP_DAYS days in $BACKUP_DIR"
if [ "$DRY_RUN" = "1" ]; then
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'n8n-backup-*.tar.gz' -mtime +"$KEEP_DAYS" -print 2>/dev/null | sed 's/^/  (dry-run) would delete /' || true
else
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'n8n-backup-*.tar.gz' -mtime +"$KEEP_DAYS" -print -delete
fi

# ── 6. Optional off-server copy ──────────────────────────────────────────────
if [ -n "$RCLONE_REMOTE" ]; then
  log "copying to $RCLONE_REMOTE"
  run rclone copy "$ARCHIVE" "$RCLONE_REMOTE"
fi
log "backup finished"
