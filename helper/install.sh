#!/usr/bin/env bash
# Connects this server to Burgut at {{ORIGIN}}. Safe to run again.
# It starts with watching only. This first install trusts the Burgut it comes from; later, "sudo burgut-helper update"
# takes the helper from a release on GitHub and runs this file from there with BURGUT_HELPER_FILE, never from Burgut.
# Remove it with: sudo systemctl disable --now burgut-helper burgut-guard.timer
set -euo pipefail
main() {
  local from='{{ORIGIN}}' code="${1:-}" lib=/usr/local/lib/burgut
  [ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
  [ -n "$code" ] || [ -s /etc/burgut/helper.json ] || { echo "The code is missing. Copy the whole command from Burgut."; exit 1; }
  command -v systemctl > /dev/null || { echo "This needs a Linux server with systemd."; exit 1; }
  command -v python3 > /dev/null || { echo "Python 3 is missing. On Ubuntu or Debian: sudo apt-get install -y python3"; exit 1; }
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || { echo "This needs Python 3.9 or newer."; exit 1; }
  case "$from" in "{{"*) # from a release, not from Burgut: only with the helper that came with it
    [ -n "${BURGUT_HELPER_FILE:-}" ] && [ -z "$code" ] || { echo "To update the helper, use: sudo burgut-helper update"; exit 1; } ;;
  esac
  install -d -m 755 "$lib"
  if [ -n "${BURGUT_HELPER_FILE:-}" ]; then
    install -m 600 "$BURGUT_HELPER_FILE" "$lib/helper.py.new"
  else
    curl -fsS "$from/helper/helper.py" -o "$lib/helper.py.new"
  fi
  python3 -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf8").read())' "$lib/helper.py.new"
  [ ! -e "$lib/helper.py" ] || cp -p "$lib/helper.py" "$lib/helper.py.before"
  mv "$lib/helper.py.new" "$lib/helper.py"
  chmod 644 "$lib/helper.py"
  printf '#!/bin/sh\nexec /usr/bin/env python3 -I %s/helper.py "$@"\n' "$lib" > /usr/local/bin/burgut-helper
  chmod 755 /usr/local/bin/burgut-helper
  [ -z "$code" ] || burgut-helper join "$from" "$code"
  cat > "$lib/guard.sh" << 'GUARD'
#!/bin/sh
# Published apps may use the internet and the apps of their own group. They may not reach programs of this server itself,
# except its websites, nor private networks: those of the hosting company, other servers that trust private addresses,
# the ports other containers publish on this server (Docker forwards them to private addresses), and the address where a
# hosting company hands out the server's own keys and settings. Runs every minute; the helper starts no app without it.
set -eu
six() { [ -e /proc/net/if_inet6 ] && command -v ip6tables > /dev/null; }

# Traffic that apps start to this server itself: only its websites.
INPUT_RULES='iptables -i vdn+ -d 169.254.0.0/16 -j DROP
iptables -i vdn+ -p tcp -m multiport --dports 80,443 -j ACCEPT
iptables -i vdn+ -p udp --dport 443 -j ACCEPT
iptables -i vdn+ -m conntrack --ctstate NEW -j DROP'
if six; then INPUT_RULES="$INPUT_RULES
ip6tables -i vdn+ -m conntrack --ctstate NEW -j DROP"; fi
whole=yes
for line in $(echo "$INPUT_RULES" | tr ' ' '~'); do
  # shellcheck disable=SC2046 # the rule is words on purpose
  set -- $(echo "$line" | tr '~' ' ')
  tool=$1; shift
  "$tool" -w 10 -C INPUT "$@" 2> /dev/null || whole=no
done
if [ "$whole" = no ]; then
  for line in $(echo "$INPUT_RULES" | tac | tr ' ' '~'); do
    # shellcheck disable=SC2046
    set -- $(echo "$line" | tr '~' ' ')
    tool=$1; shift
    while "$tool" -w 10 -D INPUT "$@" 2> /dev/null; do :; done
    "$tool" -w 10 -I INPUT "$@"
  done
fi

# Traffic that apps send on through this server. The web server's containers and the name servers change, so these
# rules live in a chain of their own, BURGUT-APPS, which is built anew and swapped in whole when anything differs.
doors() { # the web server's addresses: Docker sends what an app sends to a website on this server there
  docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}} {{end}}' burgut-door burgut-caddy-1 2> /dev/null | tr ' ' '\n' | grep -e "$1" | sort -u || true
}
resolvers() { # name servers that Docker asks from inside an app's network; those on this server itself it asks from outside
  cat /etc/resolv.conf /run/systemd/resolve/resolv.conf 2> /dev/null | awk '$1 == "nameserver" {print $2}' | grep -e "$1" | grep -vE '^(127\.|::1$)' | sort -u || true
}
rules() { # tool: the rules of the chain, in order
  if [ "$1" = iptables ]; then kind='\.'; nets='10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16'; else kind=':'; nets='fc00::/7 fe80::/10'; fi
  echo "-o vdn+ -j RETURN"
  for ip in $(doors "$kind"); do
    echo "-d $ip -p tcp -m multiport --dports 80,443 -j RETURN"
    echo "-d $ip -p udp --dport 443 -j RETURN"
  done
  for ip in $(resolvers "$kind"); do
    echo "-d $ip -p udp --dport 53 -j RETURN"
    echo "-d $ip -p tcp --dport 53 -j RETURN"
  done
  for net in $nets; do echo "-d $net -m conntrack --ctstate NEW -j DROP"; done
}
chain() { # tool
  tool=$1; want="$(rules "$1")"; saved="/run/burgut-guard.$1"
  "$tool" -w 10 -N DOCKER-USER 2> /dev/null || true # Docker makes it for IPv4, and never empties it
  "$tool" -w 10 -C FORWARD -j DOCKER-USER 2> /dev/null || "$tool" -w 10 -I FORWARD -j DOCKER-USER
  # Rules that older helpers put straight into DOCKER-USER.
  for old in '-d~169.254.0.0/16~-j~DROP' '-o~vdn+~-j~RETURN' '-p~udp~--dport~53~-j~RETURN' '-p~tcp~--dport~53~-j~RETURN' \
    '-d~10.0.0.0/8~-m~conntrack~--ctstate~NEW~-j~DROP' '-d~172.16.0.0/12~-m~conntrack~--ctstate~NEW~-j~DROP' \
    '-d~192.168.0.0/16~-m~conntrack~--ctstate~NEW~-j~DROP' '-d~100.64.0.0/10~-m~conntrack~--ctstate~NEW~-j~DROP' \
    '-d~169.254.0.0/16~-m~conntrack~--ctstate~NEW~-j~DROP' '-d~fc00::/7~-m~conntrack~--ctstate~NEW~-j~DROP' '-d~fe80::/10~-m~conntrack~--ctstate~NEW~-j~DROP'; do
    # shellcheck disable=SC2046
    set -- $(echo "$old" | tr '~' ' ')
    while "$tool" -w 10 -D DOCKER-USER -i vdn+ "$@" 2> /dev/null; do :; done
  done
  first="$("$tool" -w 10 -S DOCKER-USER | sed -n 2p)"
  count="$("$tool" -w 10 -S BURGUT-APPS 2> /dev/null | grep -c '^-A' || true)"
  if [ "$first" = '-A DOCKER-USER -i vdn+ -j BURGUT-APPS' ] && [ "$count" = "$(echo "$want" | grep -c .)" ] && [ "$want" = "$(cat "$saved" 2> /dev/null)" ]; then return 0; fi
  "$tool" -w 10 -N BURGUT-NEW 2> /dev/null || "$tool" -w 10 -F BURGUT-NEW
  for line in $(echo "$want" | tr ' ' '~'); do
    # shellcheck disable=SC2046
    set -- $(echo "$line" | tr '~' ' ')
    "$tool" -w 10 -A BURGUT-NEW "$@"
  done
  "$tool" -w 10 -I DOCKER-USER -i vdn+ -j BURGUT-NEW
  while "$tool" -w 10 -D DOCKER-USER -i vdn+ -j BURGUT-APPS 2> /dev/null; do :; done
  "$tool" -w 10 -F BURGUT-APPS 2> /dev/null || true
  "$tool" -w 10 -X BURGUT-APPS 2> /dev/null || true
  "$tool" -w 10 -E BURGUT-NEW BURGUT-APPS
  echo "$want" > "$saved"
}
chain iptables
if six; then chain ip6tables; fi
touch /run/burgut-guard
GUARD
  chmod 644 "$lib/guard.sh"
  cat > /etc/systemd/system/burgut-helper.service << 'CONF'
[Unit]
Description=Burgut helper
After=network-online.target docker.service
Wants=network-online.target
[Service]
ExecStartPre=-+/bin/sh /usr/local/lib/burgut/guard.sh
ExecStart=/usr/local/bin/burgut-helper run
Restart=always
RestartSec=10
MemoryMax=128M
StateDirectory=burgut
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
  cat > /etc/systemd/system/burgut-guard.service << 'CONF'
[Unit]
Description=Burgut firewall rules for published apps
After=docker.service
[Service]
Type=oneshot
ExecStart=/bin/sh /usr/local/lib/burgut/guard.sh
CONF
  cat > /etc/systemd/system/burgut-guard.timer << 'CONF'
[Unit]
Description=Burgut firewall rules, again every minute: another tool may have replaced them
[Timer]
OnBootSec=10s
OnUnitActiveSec=1min
AccuracySec=5s
[Install]
WantedBy=timers.target
CONF
  systemctl daemon-reload
  systemctl enable -q --now burgut-guard.timer
  systemctl start burgut-guard.service || echo "The firewall rules for apps could not be set, so this server will start no apps. See: journalctl -u burgut-guard"
  systemctl enable -q burgut-helper
  systemctl restart burgut-helper
  sleep 4
  if ! systemctl is-active -q burgut-helper && [ -e "$lib/helper.py.before" ]; then
    mv "$lib/helper.py.before" "$lib/helper.py"; systemctl restart burgut-helper
    echo "The new helper did not start, so the one before is back. See: journalctl -u burgut-helper"; exit 1
  fi
  rm -f "$lib/helper.py.before"
  [ -n "$code" ] || { echo "The helper is up to date."; exit 0; }
  echo "Ready. This server appears in Burgut within a minute."
  echo "Burgut may do here what you allowed, and at first only watch. To let it also find errors, read logs, restart services and put apps online:"
  echo "  sudo burgut-helper allow errors logs restart publish"
}
main "$@" # last, so a download cut off halfway does nothing
