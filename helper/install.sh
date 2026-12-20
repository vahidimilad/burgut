#!/usr/bin/env bash
# Connects this server to VueDeck at {{ORIGIN}}. Safe to run again.
# It starts with watching only. Without a code it updates the helper of a server that is connected. Remove it with: sudo systemctl disable --now vuedeck-helper
set -euo pipefail
main() {
  local from='{{ORIGIN}}' code="${1:-}" lib=/usr/local/lib/vuedeck
  [ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
  [ -n "$code" ] || [ -s /etc/vuedeck/helper.json ] || { echo "The code is missing. Copy the whole command from VueDeck."; exit 1; }
  command -v systemctl > /dev/null || { echo "This needs a Linux server with systemd."; exit 1; }
  command -v python3 > /dev/null || { echo "Python 3 is missing. On Ubuntu or Debian: sudo apt-get install -y python3"; exit 1; }
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || { echo "This needs Python 3.9 or newer."; exit 1; }
  install -d -m 755 "$lib"
  curl -fsS "$from/helper/helper.py" -o "$lib/helper.py.new"
  python3 -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf8").read())' "$lib/helper.py.new"
  [ ! -e "$lib/helper.py" ] || cp -p "$lib/helper.py" "$lib/helper.py.before"
  mv "$lib/helper.py.new" "$lib/helper.py"
  chmod 644 "$lib/helper.py"
  printf '#!/bin/sh\nexec /usr/bin/env python3 -I %s/helper.py "$@"\n' "$lib" > /usr/local/bin/vuedeck-helper
  chmod 755 /usr/local/bin/vuedeck-helper
  [ -z "$code" ] || vuedeck-helper join "$from" "$code"
  cat > "$lib/guard.sh" << 'GUARD'
#!/bin/sh
# Published apps may use the internet and the apps of their own group. They may not reach programs of this server itself,
# except its websites, nor the address where a hosting company hands out the server's own keys and settings.
set -eu
rule() { # table-command chain rule...: puts it first, once
  tool=$1 chain=$2; shift 2
  "$tool" -w 10 -D "$chain" "$@" 2> /dev/null || true
  "$tool" -w 10 -I "$chain" "$@"
}
rule iptables INPUT -i vdn+ -m conntrack --ctstate NEW -j DROP
rule iptables INPUT -i vdn+ -p udp --dport 443 -j ACCEPT
rule iptables INPUT -i vdn+ -p tcp -m multiport --dports 80,443 -j ACCEPT
rule iptables INPUT -i vdn+ -d 169.254.0.0/16 -j DROP
iptables -w 10 -N DOCKER-USER 2> /dev/null || true # Docker makes it, and never empties it
rule iptables DOCKER-USER -i vdn+ -d 169.254.0.0/16 -j DROP
if [ -e /proc/net/if_inet6 ]; then rule ip6tables INPUT -i vdn+ -m conntrack --ctstate NEW -j DROP; fi
GUARD
  chmod 644 "$lib/guard.sh"
  cat > /etc/systemd/system/vuedeck-helper.service << 'CONF'
[Unit]
Description=VueDeck helper
After=network-online.target docker.service
Wants=network-online.target
[Service]
ExecStartPre=-+/bin/sh /usr/local/lib/vuedeck/guard.sh
ExecStart=/usr/local/bin/vuedeck-helper run
Restart=always
RestartSec=10
MemoryMax=128M
StateDirectory=vuedeck
StateDirectoryMode=0700
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
CapabilityBoundingSet=CAP_DAC_OVERRIDE
[Install]
WantedBy=multi-user.target
CONF
  systemctl daemon-reload
  systemctl enable -q vuedeck-helper
  systemctl restart vuedeck-helper
  sleep 4
  if ! systemctl is-active -q vuedeck-helper && [ -e "$lib/helper.py.before" ]; then
    mv "$lib/helper.py.before" "$lib/helper.py"; systemctl restart vuedeck-helper
    echo "The new helper did not start, so the one before is back. See: journalctl -u vuedeck-helper"; exit 1
  fi
  rm -f "$lib/helper.py.before"
  [ -n "$code" ] || { echo "The helper is up to date."; exit 0; }
  echo "Ready. This server appears in VueDeck within a minute."
  echo "VueDeck may do here what you allowed, and at first only watch. To let it also find errors, read logs, restart services and put apps online:"
  echo "  sudo vuedeck-helper allow errors logs restart publish"
}
main "$@" # last, so a download cut off halfway does nothing
