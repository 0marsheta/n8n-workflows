# n8n operations: backups, retention, restore

Files in this folder are **applied by you on the VPS**. Nothing here runs automatically from this repo.

| File | Purpose |
| --- | --- |
| `n8n-backup.sh` | Daily backup: workflows + **encrypted** credentials + database → `/var/backups/n8n`, keeps 14 days |
| `n8n-retention.env` | Execution-data retention (14 days) + timezone settings |

---

## 1. Check what you have (read-only, 2 min)

SSH into the VPS, then:

```bash
docker ps --format '{{.Names}}  {{.Image}}'                      # find the n8n container name
docker exec <n8n-container> printenv | grep -E 'DB_TYPE|EXECUTIONS_DATA|TIMEZONE|N8N_ENCRYPTION_KEY' | sed -E 's/^(N8N_ENCRYPTION_KEY)=.*/\1=<set, hidden>/'
```

- No `EXECUTIONS_DATA_*` lines → n8n 2.x defaults apply: pruning **on**, 14 days, 10,000 max. ✔
- A line like `EXECUTIONS_DATA_MAX_AGE=` with a larger number, or `EXECUTIONS_DATA_PRUNE=false` → apply §2.
- `DB_TYPE` missing → SQLite (the backup script handles both).

## 2. Retention (only if §1 showed overrides)

1. Add the lines from `n8n-retention.env` to the n8n service's environment (Docker Compose `environment:` or its `.env`).
2. `docker compose up -d n8n` (recreates the container with the new settings; data volumes are kept).
3. Check the executions list in n8n after an hour: nothing older than 14 days.

## 3. Encryption key (do this first, 5 min)

n8n encrypts saved credentials with `N8N_ENCRYPTION_KEY` (or a key stored in `/home/node/.n8n/config`). **A backup can't restore credentials without it.**

```bash
docker exec <n8n-container> printenv N8N_ENCRYPTION_KEY || docker exec <n8n-container> cat /home/node/.n8n/config
```

⚠️ This prints the key on your screen: don't screen-share or record this step. Copy the key into your **password manager**. Never put it in the backup folder, in Git or in chat.

## 4. Daily backups

```bash
scp ops/n8n-backup.sh root@<your-vps>:/tmp/                       # from your PC
ssh root@<your-vps>
install -m 700 /tmp/n8n-backup.sh /usr/local/bin/n8n-backup.sh
DRY_RUN=1 /usr/local/bin/n8n-backup.sh                             # shows the plan, changes nothing
/usr/local/bin/n8n-backup.sh                                       # first real backup
ls -lh /var/backups/n8n                                            # one n8n-backup-<date>.tar.gz
echo '15 3 * * * root /usr/local/bin/n8n-backup.sh >> /var/log/n8n-backup.log 2>&1' > /etc/cron.d/n8n-backup
```

- Runs every day at 03:15 (server time). Archives are `root`-only (`600`).
- Only archives named `n8n-backup-*.tar.gz` older than 14 days are deleted. Nothing else is touched.
- **Off-server copy (recommended):** a backup on the same VPS doesn't survive losing the VPS. Install `rclone`, configure a remote (e.g. Google Drive), then add `RCLONE_REMOTE=gdrive:n8n-backups` before the command in the cron line. Also enable Contabo's snapshot feature if your plan has it.

## 5. Restore (test this once on a spare machine)

```bash
mkdir /tmp/restore && tar -xzf n8n-backup-<date>.tar.gz -C /tmp/restore
# Same N8N_ENCRYPTION_KEY as the original instance must be set on the target n8n
docker cp /tmp/restore/export <n8n-container>:/tmp/restore
docker exec -u node <n8n-container> n8n import:credentials --separate --input=/tmp/restore/credentials/
docker exec -u node <n8n-container> n8n import:workflow   --separate --input=/tmp/restore/workflows/
```

Full database restore (alternative): stop n8n, replace `database.sqlite` (or `pg_restore` the `.pgdump`), start n8n.

A backup you've never restored is a hope, not a backup. Do one test restore.
