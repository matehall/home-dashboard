#!/bin/sh
# Installerar omstartsloggen på kiosk-Pi:n. Kör som den vanliga användaren (dashbord) på Pi:n:
#   sh install.sh            skript + cron (ingen root behövs): omstartsrapport, nätvakt, ominladdning av webbläsaren
#   sh install.sh sudo       lägg dessutom till sudo-regeln för omladdning av Wi-Fi-drivrutinen och omstart vid långt nätavbrott (frågar efter lösenord)
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/bin/kiosk-events"
mkdir -p "$DEST"
cp "$HERE/report-event.sh" "$HERE/boot-report.sh" "$HERE/netwatch.sh" "$DEST/"
( crontab -l 2>/dev/null | grep -v 'kiosk-events/'
  echo "@reboot sh $DEST/boot-report.sh"
  echo "* * * * * sh $DEST/netwatch.sh" ) | crontab -
echo "cron installerad:"; crontab -l | grep kiosk-events
if [ "${1:-}" = sudo ]; then
  rule="$(id -un) ALL=(root) NOPASSWD: /usr/sbin/modprobe -r rtl8192cu, /usr/sbin/modprobe rtl8192cu, /usr/bin/systemctl reboot"
  echo "$rule" | sudo tee /etc/sudoers.d/kiosk-netwatch >/dev/null && sudo chmod 440 /etc/sudoers.d/kiosk-netwatch \
    && sudo visudo -cf /etc/sudoers.d/kiosk-netwatch && echo "sudo-regel installerad"
fi
