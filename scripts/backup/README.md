# Backup och återställning av openhabian

Varje natt 03:30 gör `backup.sh` en krypterad fil `openhabian-ÅÅÅÅ-MM-DD.tar.gz.gpg` och laddar upp den till Dropbox
(appens egen mapp, `daily/` och `monthly/`). 7 dagliga och 6 månatliga kopior sparas.

| I filen | Innehåll |
|---|---|
| `openhab.zip` | openHAB:s konfiguration, jsondb och historik (`openhab-cli backup`) |
| `dashboard/` | `dashboard.db`, `.env`, `docker-compose.yml`, `soot.json`, `tuya-local.json` |
| `system/` | `/etc/mosquitto`, crontab |

Inte med: själva operativsystemet, openHAB:s SSH-nyckel (`etc/host.key`, skapas om) och kiosk-Pi:n (se `../kiosk/install.sh`).

**Lösenordet** finns i `~/.config/pi-backup/passphrase` på Pi:n. Spara det även i en lösenordshanterare.
Utan det går kopiorna inte att öppna.

## Installera

1. Skapa en app på https://www.dropbox.com/developers/apps: *Scoped access*, *App folder*.
2. Under *Permissions*: `account_info.read`, `files.metadata.write`, `files.content.write`, `files.content.read`. Spara.
3. Under *Settings*, *Redirect URIs*: lägg till `http://localhost:53682/`.
4. `scripts/backup/install.sh`
5. Logga in (porten skickas vidare så att webbläsaren på din dator når Pi:n):
   `ssh -t -L 53682:localhost:53682 openhabian@192.168.1.8 '~/bin/rclone config'`
   Välj `n` (ny), namn `dropbox`, typ `dropbox`, ange appens *App key* och *App secret*, `n` för avancerade val,
   `y` för webbläsaren och öppna länken som visas.
6. Provkör: `ssh openhabian@192.168.1.8 '~/bin/pi-backup.sh'`

## Kontrollera

`ssh openhabian@192.168.1.8 'cat ~/.cache/pi-backup/last-success; tail ~/.cache/pi-backup/backup.log'`

Det finns inget larm om backupen slutar fungera.

## Återställa

1. Installera openHABian på ett nytt SD-kort och låt installationen bli klar. Installera Docker (`openhabian-config`).
2. Hämta senaste filen från Dropbox och kopiera den till Pi:n.
3. Packa upp:
   `mkdir ~/restore && gpg -d openhabian-ÅÅÅÅ-MM-DD.tar.gz.gpg | tar xzf - -C ~/restore`
4. openHAB:
   `sudo systemctl stop openhab && sudo openhab-cli restore ~/restore/openhab.zip && sudo systemctl start openhab`
5. Mosquitto:
   `sudo tar xzf ~/restore/system/mosquitto.tar.gz -C /etc && sudo systemctl restart mosquitto`
6. Dashboarden:
   ```bash
   mkdir -p ~/dashboard-docker/data && cd ~/restore/dashboard
   cp docker-compose.yml .env ~/dashboard-docker/
   cp dashboard.db ~/dashboard-docker/data/
   cp soot.json tuya-local.json ~/dashboard-docker/data/ 2>/dev/null || true
   cd ~/dashboard-docker && docker compose up -d
   ```
   Containern kör som användare 1000; kontrollera ägaren på `data/` om den inte kan skriva.
7. Kör `scripts/backup/install.sh` igen, lägg tillbaka det gamla lösenordet i lösenordsfilen och logga in mot Dropbox.
