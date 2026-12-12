#!/usr/bin/env bash
# Körs på openhabian (cron). Packar data och inställningar till en krypterad fil och laddar upp den med rclone.
# Sparar 7 dagliga och 6 månatliga kopior. Återställning: se README.md i samma mapp.
set -euo pipefail
umask 077
export PATH="$HOME/bin:$PATH"

REMOTE="${BACKUP_REMOTE:-dropbox:}"
PASSFILE="$HOME/.config/pi-backup/passphrase"
BASE="$HOME/.cache/pi-backup"
WORK="$BASE/work"
APP="$HOME/dashboard-docker"
CONTAINER=home-dashboard
NAME="openhabian-$(date +%F).tar.gz.gpg"
OUT="$BASE/$NAME"
KEEP_DAILY=7
KEEP_MONTHLY=6
MAX_BYTES=$((6 * 1000 * 1000 * 1000))

log() { echo "$(date '+%F %T') $*"; }
trap 'log "MISSLYCKADES på rad $LINENO"' ERR
cleanup() { rm -rf "$WORK"; docker exec "$CONTAINER" rm -f /tmp/backup.db >/dev/null 2>&1 || true; }
trap cleanup EXIT

[ -s "$PASSFILE" ] || { log "lösenordsfil saknas: $PASSFILE"; exit 1; }
rm -rf "$WORK"; mkdir -p "$WORK/dashboard" "$WORK/system"
rm -f "$BASE"/openhabian-*.gpg

log "openHAB"
# Skriptet klagar på host.key som bara openhab-användaren får läsa; den skapas om vid behov.
openhab-cli backup --noroot "$WORK/openhab.zip" </dev/null >"$BASE/openhab-backup.log" 2>&1
unzip -tqq "$WORK/openhab.zip"

log "dashboardens databas"
docker exec "$CONTAINER" rm -f /tmp/backup.db
docker exec -w /app/server "$CONTAINER" node -e '
const s = require("sqlite3");
const d = new s.Database("data/dashboard.db", s.OPEN_READONLY);
d.run("VACUUM INTO \x27/tmp/backup.db\x27", (e) => { if (e) { console.error(e.message); process.exit(1); } });'
docker exec "$CONTAINER" cat /tmp/backup.db >"$WORK/dashboard/dashboard.db"
python3 -I -c 'import sqlite3, sys
r = sqlite3.connect(sys.argv[1]).execute("pragma quick_check").fetchone()[0]
sys.exit(0 if r == "ok" else "databasen är trasig: " + r)' "$WORK/dashboard/dashboard.db"

log "inställningar"
cp "$APP/docker-compose.yml" "$APP/.env" "$WORK/dashboard/"
for f in soot.json tuya-local.json; do
  if [ -f "$APP/data/$f" ]; then cp "$APP/data/$f" "$WORK/dashboard/"; fi
done
tar -czf "$WORK/system/mosquitto.tar.gz" -C /etc mosquitto
crontab -l >"$WORK/system/crontab.txt" 2>/dev/null || true

log "packar och krypterar"
tar -C "$WORK" -czf - . | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$PASSFILE" \
  --symmetric --cipher-algo AES256 -o "$OUT"

log "laddar upp $NAME ($(du -h "$OUT" | cut -f1))"
rclone copyto "$OUT" "${REMOTE}daily/$NAME"
# Månadens första lyckade kopia sparas även som månadskopia.
month="${NAME%-??.tar.gz.gpg}"
if ! rclone lsf "$REMOTE" --recursive --files-only | grep -q "^monthly/$month-"; then
  rclone copyto "$OUT" "${REMOTE}monthly/$NAME"
fi

# Gallrar på antal, inte ålder, så att gamla kopior finns kvar om nya slutar komma.
prune() {
  rclone lsf "${REMOTE}$1" --files-only | { grep '^openhabian-' || true; } | sort -r | tail -n +"$(($2 + 1))" |
    while read -r old; do rclone deletefile "${REMOTE}$1/$old"; done
}
prune daily "$KEEP_DAILY"
prune monthly "$KEEP_MONTHLY"

bytes=$(rclone size "$REMOTE" --json | python3 -I -c 'import json, sys; print(json.load(sys.stdin)["bytes"])')
if [ "$bytes" -gt "$MAX_BYTES" ]; then log "VARNING: backuperna tar $((bytes / 1000000)) MB"; fi
rm -f "$OUT"
date '+%F %T' >"$BASE/last-success"
log "klart"
