#!/bin/sh
# Körs varje minut från cron. Mäter om kiosken når gatewayen och dashboarden, och läker det som går:
#   - nätet tillbaka efter avbrott på minst 2 min: rapportera avbrottet och starta om webbläsaren (annars ligger
#     Chromiums felsida med dinosaurien kvar tills någon rör skärmen)
#   - 5 min utan gateway: slå av och på Wi-Fi  (kräver sudo-regeln från install.sh, annars hoppas steget över)
#   - 15 min utan gateway: starta om Pi:n, högst en gång i timmen (så att en strömlös router inte ger omstartsloop)
HERE="$(dirname "$0")"
DASHBOARD="${DASHBOARD_URL:-http://192.168.1.8:3000}"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/kiosk-events"
mkdir -p "$STATE"
now=$(date +%s)

gw=$(ip route 2>/dev/null | awk '/^default/ {print $3; exit}')
if [ -n "$gw" ] && ping -c 1 -W 3 "$gw" >/dev/null 2>&1; then
  if [ -f "$STATE/down-since" ]; then
    since=$(cat "$STATE/down-since"); dur=$(( now - since )); rm -f "$STATE/down-since" "$STATE/wifi-reset-at"
    if [ "$dur" -ge 120 ]; then
      sh "$HERE/report-event.sh" net-outage "nätet tillbaka" "$dur" "" "" "$(( since * 1000 ))"
      pkill -x chromium && sh "$HERE/report-event.sh" browser-restart "laddar om sidan efter nätavbrott"
    fi
  fi
  sh "$HERE/report-event.sh" flush   # skicka det som köats under avbrottet
  exit 0
fi

[ -f "$STATE/down-since" ] || echo "$now" > "$STATE/down-since"
down=$(( now - $(cat "$STATE/down-since") ))

if [ "$down" -ge 300 ] && [ ! -f "$STATE/wifi-reset-at" ] && sudo -n true 2>/dev/null; then
  echo "$now" > "$STATE/wifi-reset-at"
  sh "$HERE/report-event.sh" wifi-reset "Wi-Fi av/på efter $(( down / 60 )) min utan nät"
  sudo -n nmcli radio wifi off; sleep 3; sudo -n nmcli radio wifi on
fi

if [ "$down" -ge 900 ] && sudo -n true 2>/dev/null; then
  last=$(cat "$STATE/last-reboot" 2>/dev/null || echo 0)
  if [ $(( now - last )) -ge 3600 ]; then
    echo "$now" > "$STATE/last-reboot"
    sh "$HERE/report-event.sh" net-reboot "omstart efter $(( down / 60 )) min utan nät"
    sudo -n systemctl reboot
  fi
fi
