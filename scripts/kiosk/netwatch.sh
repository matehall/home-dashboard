#!/bin/sh
# Körs varje minut från cron. Mäter om kiosken når gatewayen och dashboarden, och läker det som går:
#   - nätet tillbaka efter avbrott på minst 2 min: rapportera avbrottet och starta om webbläsaren (annars ligger
#     Chromiums felsida med dinosaurien kvar tills någon rör skärmen)
#   - tom skärm: nätet är uppe men skärmen är enfärgad (vit sida efter en ominladdning mitt i ett Wi-Fi-haveri) i minst
#     3 kontroller i rad: starta om webbläsaren, högst en gång per 10 min
#   - 5 min utan gateway: ladda om Wi-Fi-kortets drivrutin, en gång per avbrott. USB-kortet (rtl8192cu) kan låsa sig
#     så att det inte ser några nät alls, och då räcker det att ladda om drivrutinen (kräver sudo-regeln från install.sh)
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

  # Tom skärm: ta en miniatyr av skärmen (0,1x) och räkna unika färger. Dashboarden har tusentals, en enfärgad skärm
  # högst ett par. Chromium kan stå kvar med en vit sida utan fel, och bara en omstart rättar det.
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}"
  colors=$(grim -s 0.1 -t ppm - 2>/dev/null | tail -c +15 | od -An -v -tx1 -w3 | sort -u | wc -l)
  if [ "$colors" -gt 0 ] && [ "$colors" -le 8 ]; then
    n=$(( $(cat "$STATE/blank-count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$STATE/blank-count"
    last=$(cat "$STATE/blank-restart-at" 2>/dev/null || echo 0)
    if [ "$n" -ge 3 ] && [ $(( now - last )) -ge 600 ]; then
      echo "$now" > "$STATE/blank-restart-at"; rm -f "$STATE/blank-count"
      sh "$HERE/report-event.sh" browser-restart "tom skärm i $n kontroller, startade om webbläsaren"
      pkill -x chromium
    fi
  else
    rm -f "$STATE/blank-count"   # $colors = 0 betyder att grim inte kunde ta bilden: räkna inte det som tomt
  fi
  exit 0
fi

[ -f "$STATE/down-since" ] || echo "$now" > "$STATE/down-since"
down=$(( now - $(cat "$STATE/down-since") ))

DRIVER=rtl8192cu
if [ "$down" -ge 300 ] && [ ! -f "$STATE/wifi-reset-at" ]; then
  echo "$now" > "$STATE/wifi-reset-at"
  # Utan sudo-regeln misslyckas första kommandot, och då rapporteras ingenting.
  if sudo -n /usr/sbin/modprobe -r "$DRIVER" 2>/dev/null; then
    sleep 3; sudo -n /usr/sbin/modprobe "$DRIVER"
    sh "$HERE/report-event.sh" wifi-reset "laddade om Wi-Fi-drivrutinen efter $(( down / 60 )) min utan nät"
  fi
fi

if [ "$down" -ge 900 ] && [ -f /etc/sudoers.d/kiosk-netwatch ]; then
  last=$(cat "$STATE/last-reboot" 2>/dev/null || echo 0)
  if [ $(( now - last )) -ge 3600 ]; then
    echo "$now" > "$STATE/last-reboot"
    sh "$HERE/report-event.sh" net-reboot "omstart efter $(( down / 60 )) min utan nät"
    sudo -n systemctl reboot
  fi
fi
