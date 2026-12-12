#!/usr/bin/env bash
# Installerar backupen på openhabian. Kör från den här datorn: scripts/backup/install.sh [användare@värd]
# Kräver inte sudo. Går att köra igen; lösenordsfilen skrivs aldrig över.
set -euo pipefail
HOST="${1:-openhabian@192.168.1.8}"
DIR="$(cd "$(dirname "$0")" && pwd)"

ssh "$HOST" 'mkdir -p ~/bin ~/.config/pi-backup ~/.cache/pi-backup'
scp -q "$DIR/backup.sh" "$HOST:bin/pi-backup.sh"
ssh "$HOST" 'bash -s' <<'REMOTE'
set -euo pipefail
chmod 755 ~/bin/pi-backup.sh
if ! ~/bin/rclone version >/dev/null 2>&1; then
  tmp=$(mktemp -d); cd "$tmp"
  ver=$(curl -fsS https://downloads.rclone.org/version.txt | awk '{print $2}')
  zip="rclone-$ver-linux-arm64.zip"
  curl -fsSO "https://downloads.rclone.org/$ver/$zip"
  curl -fsS "https://downloads.rclone.org/$ver/SHA256SUMS" | grep " $zip\$" | sha256sum -c -
  unzip -q "$zip"
  install -m 755 "${zip%.zip}/rclone" ~/bin/rclone
  cd ~; rm -rf "$tmp"
fi
pass=~/.config/pi-backup/passphrase
if [ ! -s "$pass" ]; then
  (umask 077; head -c 24 /dev/urandom | base64 >"$pass")
  echo "Nytt lösenord skapat i $pass. Spara det i din lösenordshanterare."
fi
line='30 3 * * * $HOME/bin/pi-backup.sh >>$HOME/.cache/pi-backup/backup.log 2>&1'
{ crontab -l 2>/dev/null | grep -v pi-backup.sh || true; echo "$line"; } | crontab -
~/bin/rclone version | head -1
crontab -l | grep pi-backup
REMOTE
