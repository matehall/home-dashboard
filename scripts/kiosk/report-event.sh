#!/bin/sh
# Rapportera en händelse till dashboarden. Händelsen läggs först i en kö på disk och skickas sedan, så att den inte
# försvinner när nätet är nere (t.ex. vid Wi-Fi-haveri). Dashboarden ignorerar dubbletter, så omsändning är ofarlig.
#   report-event.sh KIND [NOTE] [DURATION_S] [PREV_END_MS] [WIFI_ERRORS] [TS_MS]
#   report-event.sh flush        skicka bara det som ligger i kön
# KIND: boot | net-outage | browser-restart | wifi-reset | net-reboot
DASHBOARD="${DASHBOARD_URL:-http://192.168.1.8:3000}"
DEVICE="${DEVICE_NAME:-kiosk}"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/kiosk-events"
QUEUE="$STATE/queue"
mkdir -p "$STATE"

if [ "${1:-flush}" != flush ]; then
  ts="${6:-$(( $(date +%s) * 1000 ))}"
  note=$(printf '%s' "${2:-}" | tr -d '"\\|\t\n' | cut -c1-200)
  printf '%s|%s|%s|%s|%s|%s\n' "$ts" "$1" "$note" "${3:-}" "${4:-}" "${5:-}" >> "$QUEUE"
fi

[ -s "$QUEUE" ] || exit 0
# Fälten skiljs med | (tab slår ihop tomma fält i read). Kön är liten; skicka rad för rad och behåll de som inte gick fram. Bara 2xx och 400 tas bort (400 = ogiltig, skulle aldrig gå igenom).
tmp="$QUEUE.new"; : > "$tmp"
while IFS='|' read -r ts kind note dur prev wifi; do
  [ -n "$ts" ] || continue
  num() { [ -n "$1" ] && printf '%s' "$1" || printf 'null'; }
  body=$(printf '{"device":"%s","kind":"%s","ts":%s,"note":"%s","durationS":%s,"prevEndTs":%s,"wifiErrors":%s}' \
    "$DEVICE" "$kind" "$ts" "$note" "$(num "$dur")" "$(num "$prev")" "$(num "$wifi")")
  code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "$body" "$DASHBOARD/api/device-events")
  case "$code" in 2??|400) ;; *) printf '%s|%s|%s|%s|%s|%s\n' "$ts" "$kind" "$note" "$dur" "$prev" "$wifi" >> "$tmp" ;; esac
done < "$QUEUE"
mv "$tmp" "$QUEUE"
