#!/bin/sh
# Körs vid varje start (cron @reboot). Väntar på klockan, räknar ut när Pi:n startade och rapporterar omstarten
# tillsammans med när förra starten slutade logga och hur många Wi-Fi-fel som fanns i slutet av den loggen.
# Journalen saknar markering för ren avstängning, så vi rapporterar fakta och gissar inte orsak.
HERE="$(dirname "$0")"
for _ in $(seq 1 60); do
  [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] && break
  sleep 5
done
now_ms=$(( $(date +%s) * 1000 ))
up_s=$(cut -d. -f1 /proc/uptime)
boot_ms=$(( now_ms - up_s * 1000 ))
prev_end=$(journalctl -b -1 -n 1 -o short-unix --no-pager 2>/dev/null | head -1 | cut -d' ' -f1 | cut -d. -f1)
[ -n "$prev_end" ] && case "$prev_end" in *[!0-9]*) prev_end= ;; esac
wifi_errors=$(journalctl -b -1 -n 300 --no-pager 2>/dev/null | grep -cE 'brcmf|ASSOC-REJECT|Association request to the driver failed|ssid-not-found')
sh "$HERE/report-event.sh" boot "" "" "${prev_end:+${prev_end}000}" "${wifi_errors:-0}" "$boot_ms"
