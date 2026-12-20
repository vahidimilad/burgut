#!/usr/bin/env bash
# Installs VueDeck from this folder, or updates it: sudo bash server/install.sh deck.example.com you@example.com
# Without a domain: sudo bash server/install.sh localhost you@example.com
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
. ./address.sh
[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
[ $# = 2 ] || { echo "Use: sudo bash server/install.sh deck.example.com you@example.com"; exit 1; }
install -d -m 700 /var/lib/vuedeck /var/lib/vuedeck/sites /var/lib/vuedeck/door
if grep -q '^DECK_ADDRESS=' .env 2>/dev/null; then
  start_new || { echo "The new VueDeck did not start, and its old program is gone. Put the old folder back and run this again. Next time use: sudo vuedeck update new-folder"; exit 1; }
  echo "Updated. To change the address or to get in again, use the command: sudo vuedeck"; exit 0
fi
new="$(address "$1")"
if ! docker compose version > /dev/null 2>&1; then
  command -v apt-get > /dev/null || { echo "Install Docker with Compose first: https://docs.docker.com/engine/install/"; exit 1; }
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q && apt-get install -yq docker.io docker-compose-v2 docker-buildx || { echo "Install Docker with Compose first: https://docs.docker.com/engine/install/"; exit 1; }
fi
docker info > /dev/null 2>&1 || systemctl enable --now docker
umask 077
grep -q '^DECK_SECRET=.' .env 2>/dev/null || echo "DECK_SECRET=$(head -c 32 /dev/urandom | base64)" >> .env
write_address "$new"
docker compose up -d --build --wait || { sed -i '/^DECK_ADDRESS=/d' .env; echo "VueDeck did not start. Fix what is written above and run this again."; exit 1; }
chmod 755 vuedeck; ln -sf "$PWD/vuedeck" /usr/local/bin/vuedeck
echo
vuedeck owner "$2"
[[ "$new" = https://* ]] || echo "First run this on your own computer and leave it open: ssh -L 8790:localhost:8790 ${SUDO_USER:-you}@this-server"
echo "Later, set up backups in VueDeck under Settings. Until then, keep a copy of $PWD/.env in your password manager."
