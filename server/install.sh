#!/usr/bin/env bash
# Installs Burgut from this folder, or updates it: sudo bash server/install.sh deck.example.com you@example.com
# Without a domain: sudo bash server/install.sh localhost you@example.com
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
. ./address.sh
[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
[ $# = 2 ] || { echo "Use: sudo bash server/install.sh deck.example.com you@example.com"; exit 1; }
install -d -m 700 /var/lib/burgut /var/lib/burgut/sites /var/lib/burgut/door
if grep -q '^DECK_ADDRESS=' .env 2>/dev/null; then
  start_new || { echo "The new Burgut did not start, and its old program is gone. Put the old folder back and run this again. Next time use: sudo burgut update new-folder"; exit 1; }
  echo "Updated. To change the address or to get in again, use the command: sudo burgut"; exit 0
fi
# Lets in only SSH and the web when the server has ufw and it is off. An SSH port is let in before the firewall goes on,
# so nobody is locked out. The ports Docker publishes (80 and 443) pass it anyway, which is what Burgut needs.
firewall() {
  command -v ufw > /dev/null || { echo "There is no ufw here, so no firewall was switched on. In your hosting company's firewall, let in only SSH, 80 and 443."; return 0; }
  if grep -q '^Status: active' <<< "$(ufw status 2> /dev/null)"; then echo "The firewall (ufw) was already on and was left as it is. It must let in 80/tcp and 443."; return 0; fi
  local ports p
  ports="$( { sshd -T 2> /dev/null | awk '$1 == "port" { print $2 }'; ss -Hltnp 2> /dev/null | awk '/"sshd"/ { n = split($4, a, ":"); print a[n] }'; } | grep -E '^[0-9]+$' | sort -un | tr '\n' ' ')"
  [ -n "${ports// /}" ] || ports=22
  for p in $ports; do # "limit" can be skipped without an error where the kernel lacks a module, so look whether the rule is there
    ufw limit "$p/tcp" > /dev/null 2>&1 || true
    grep -qE "^ufw (limit|allow) $p/tcp\$" <<< "$(ufw show added 2> /dev/null)" || ufw allow "$p/tcp" > /dev/null 2>&1 || true
    grep -qE "^ufw (limit|allow) $p/tcp\$" <<< "$(ufw show added 2> /dev/null)" || { echo "The firewall (ufw) was left off: SSH could not be let in."; return 0; }
  done
  { ufw allow 80/tcp && ufw allow 443 && ufw default deny incoming && ufw default allow outgoing; } > /dev/null || { echo "The firewall (ufw) was left off: its rules could not be set."; return 0; }
  if ufw --force enable > /dev/null; then echo "Switched on the firewall (ufw): only SSH (port ${ports% }), 80 and 443 come in."; else echo "The firewall (ufw) could not be switched on. Burgut works without it."; fi
}
new="$(address "$1")"
if ! docker compose version > /dev/null 2>&1; then
  command -v apt-get > /dev/null || { echo "Install Docker with Compose first: https://docs.docker.com/engine/install/"; exit 1; }
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -yq docker.io docker-compose-v2 docker-buildx || apt-get install -yq docker.io docker-compose docker-buildx || true # Ubuntu, Debian
  docker compose version > /dev/null 2>&1 || { echo "Install Docker with Compose first: https://docs.docker.com/engine/install/"; exit 1; }
fi
docker info > /dev/null 2>&1 || systemctl enable --now docker
umask 077
grep -q '^DECK_SECRET=.' .env 2>/dev/null || echo "DECK_SECRET=$(head -c 32 /dev/urandom | base64)" >> .env
write_address "$new"
docker compose up -d --build --wait || { sed -i '/^DECK_ADDRESS=/d' .env; echo "Burgut did not start. Fix what is written above and run this again."; exit 1; }
mkdir -p /var/lib/burgut; cp Caddyfile /var/lib/burgut/Caddyfile.used # what Caddy started with
firewall
chmod 755 burgut; ln -sf "$PWD/burgut" /usr/local/bin/burgut
echo
burgut owner "$2"
[[ "$new" = https://* ]] || echo "First run this on your own computer and leave it open: ssh -L 8790:localhost:8790 ${SUDO_USER:-you}@this-server"
echo "Later, set up backups in Burgut under Settings. Until then, keep a copy of $PWD/.env in your password manager."
