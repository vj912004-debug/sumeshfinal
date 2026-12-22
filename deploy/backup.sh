#!/bin/sh
# Nightly database backup. Add to cron:  30 1 * * *  /path/to/sumeshfinal/deploy/backup.sh
# Restore into an empty database:  pg_restore --no-owner -d <connection string> backups/<file>
# Copy the backups folder to another place as well: a backup on the same disk does not survive a disk failure.
set -eu
umask 077
cd "$(dirname "$0")/.."
mkdir -p backups
# The same database the ERP uses: DATABASE_URL from .env (Supabase), else the one in docker compose.
[ -n "${DATABASE_URL:-}" ] || DATABASE_URL=$(sed -n 's/^DATABASE_URL=//p' .env 2>/dev/null | tail -1)
file="backups/erp-$(date +%Y-%m-%d-%H%M).dump"
trap 'rm -f "$file.part"' EXIT
if [ -n "${DATABASE_URL:-}" ]; then pg_dump --format=custom --no-owner "$DATABASE_URL" > "$file.part"
else docker compose exec -T db pg_dump -U erp --format=custom --no-owner erp > "$file.part"; fi
[ -s "$file.part" ] || { echo "Backup is empty" >&2; exit 1; }
mv "$file.part" "$file"
# Off-site copy: set up a remote with "rclone config", then BACKUP_REMOTE=name:folder in .env
remote=${BACKUP_REMOTE:-$(sed -n 's/^BACKUP_REMOTE=//p' .env 2>/dev/null | tail -1)}
[ -z "$remote" ] || rclone copy "$file" "$remote"
find backups -name 'erp-*.dump' -mtime +30 -delete
echo "Saved $file"
