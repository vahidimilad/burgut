# shellcheck shell=bash
# Shared by install.sh and burgut. Works in the folder of .env.

# "deck.example.com" becomes "https://deck.example.com"; "localhost" is for a Burgut without a domain.
address() {
  local name="${1#https://}"; name="${name%/}"; name="${name,,}"
  [ "$name" != localhost ] || { echo http://localhost:8790; return; }
  [[ "$name" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$ ]] || { echo "\"$1\" is not a web address such as deck.example.com" >&2; return 1; }
  local found; found="$(getent ahosts "$name" | awk '{print $1}' | sort -u || true)"
  [ -n "$found" ] || { echo "$name does not exist yet. Where you bought the domain, add an A record for $name with this server's IP address, wait some minutes and run this again." >&2; return 1; }
  if ! ip -o addr | awk '{sub("/.*","",$4); print $4}' | grep -xF "$found" > /dev/null; then
    echo "Note: $name leads to ${found//$'\n'/, }, which this server does not know as its own address. If that is not this server, HTTPS will not work." >&2
  fi
  echo "https://$name"
}

# The helper on this server, if there is one, lets the new web server in to the apps at once.
wake_helper() { systemctl kill -s HUP burgut-helper > /dev/null 2>&1 || true; }

write_address() {
  local web=web; [[ "$1" != http://localhost:* ]] || web=
  { grep -vE '^(DECK_ADDRESS|COMPOSE_PROFILES)=' .env 2>/dev/null || true; printf 'DECK_ADDRESS=%s\nCOMPOSE_PROFILES=%s\n' "$1" "$web"; } > .env.new
  chmod 600 .env.new; mv .env.new .env
  # Only one web server can have the ports. A helper that runs here made its own while Burgut had no domain.
  [ -z "$web" ] || docker rm -f burgut-door > /dev/null 2>&1 || true
  [ -n "$web" ] || docker compose --profile web rm -sf caddy > /dev/null 2>&1 || true
}

# Builds and starts the program in this folder. The web server starts again only when its settings changed.
start_new() {
  local web="/var/lib/burgut/Caddyfile.used"
  docker compose up -d --build --wait || return 1
  # Caddy reads its file at the start, from the folder that was there then: a changed one needs a new Caddy.
  if ! cmp -s Caddyfile "$web" && docker compose ps --services | grep -qx caddy; then docker compose up -d --force-recreate --no-deps --wait caddy || return 1; fi
  cp Caddyfile "$web"
  wake_helper
}
