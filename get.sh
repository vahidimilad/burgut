#!/usr/bin/env bash
# Installs Burgut on this server in one go:
#   curl -fsSL https://raw.githubusercontent.com/vahidimilad/burgut/main/get.sh | sudo bash -s -- deck.example.com you@example.com
# Or read it first:
#   curl -fsSLO https://raw.githubusercontent.com/vahidimilad/burgut/main/get.sh && less get.sh && sudo bash get.sh deck.example.com you@example.com
#
# It takes the newest release from GitHub, checks its SHA-256 sum, puts it in /opt/burgut and runs server/install.sh.
# BURGUT_VERSION=v1.2.3 takes that release. BURGUT_FILE=/path/burgut-v1.2.3.tar.gz takes a file you have
# (with its .sha256 next to it, if there is one). BURGUT_REPO=you/your-fork takes the releases of a fork.
# "bash get.sh --fetch file.tar.gz" only downloads and checks; "sudo burgut update" uses that.
set -euo pipefail

REPO="${BURGUT_REPO:-vahidimilad/burgut}"
HOME_DIR=/opt/burgut
WORK=

say() { printf '%s\n' "$*" >&2; }
fail() { say "$*"; exit 1; }

# Downloads the release to $1 and checks it. Nothing is left behind when that fails.
fetch() {
  local out="$1" tag="${BURGUT_VERSION:-}" base sum
  command -v curl > /dev/null || fail "curl is missing. On Ubuntu or Debian: sudo apt-get install -y curl"
  command -v sha256sum > /dev/null || fail "sha256sum is missing (it comes with coreutils)."
  if [ -n "${BURGUT_FILE:-}" ]; then
    [ -f "$BURGUT_FILE" ] || fail "There is no $BURGUT_FILE."
    if [ -f "$BURGUT_FILE.sha256" ]; then
      sum="$(awk '{print $1; exit}' "$BURGUT_FILE.sha256")"
      echo "$sum  $BURGUT_FILE" | sha256sum -c --quiet - > /dev/null 2>&1 || fail "$BURGUT_FILE does not match its .sha256 file."
    fi
    cp "$BURGUT_FILE" "$out"; return
  fi
  if [ -z "$tag" ]; then
    tag="$(curl -fsSL --retry 3 "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/^ *"tag_name": *"\([^"]*\)".*/\1/p' | head -1)" || true
    [ -n "$tag" ] || fail "Could not find the newest release of $REPO on GitHub. Check that this server reaches github.com."
  fi
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "\"$tag\" is not a release such as v1.2.3."
  base="https://github.com/$REPO/releases/download/$tag/burgut-$tag.tar.gz"
  say "Downloading Burgut $tag."
  curl -fsSL --retry 3 "$base" -o "$out.part" || { rm -f "$out.part"; fail "Could not download $base"; }
  sum="$(curl -fsSL --retry 3 "$base.sha256" | awk '{print $1; exit}')" || true
  [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || { rm -f "$out.part"; fail "Could not download the SHA-256 sum of the release."; }
  echo "$sum  $out.part" | sha256sum -c --quiet - > /dev/null 2>&1 || { rm -f "$out.part"; fail "The download does not match its SHA-256 sum. Nothing was installed."; }
  mv "$out.part" "$out"
}

# What Burgut needs from the server, checked before anything changes.
check() {
  [ "$(id -u)" = 0 ] || fail "Run it with sudo."
  [ "$(uname -s)" = Linux ] || fail "Burgut runs on Linux."
  case "$(uname -m)" in x86_64 | aarch64) ;; *) fail "Burgut runs on x86_64 and arm64 (aarch64) servers, not on $(uname -m)." ;; esac
  command -v systemctl > /dev/null && [ -d /run/systemd/system ] || fail "This needs a Linux server with systemd, such as Ubuntu or Debian."
  command -v tar > /dev/null || fail "tar is missing."
  local mem disk
  mem="$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)"
  [ "$mem" -ge 900 ] || fail "Burgut needs at least 1 GB of memory; this server has $mem MB."
  disk="$(df -Pm /opt | awk 'NR == 2 {print $4}')"
  [ "$disk" -ge 3000 ] || fail "Burgut needs at least 3 GB of free disk; /opt has $disk MB."
  local name="${1#https://}"; name="${name%/}"
  if [ "$name" != localhost ] && ! getent ahosts "$name" > /dev/null; then
    fail "$name does not exist yet. Where you bought the domain, add an A record for $name with this server's IP address, wait some minutes and run this again."
  fi
  if [ "${1:-}" != localhost ] && command -v ss > /dev/null; then
    local busy; busy="$(ss -Hltn 'sport = :80 or sport = :443' 2> /dev/null | awk '{print $4}' | sed 's/.*://' | sort -u | tr '\n' ' ')"
    [ -z "$busy" ] || fail "Another program already uses port ${busy% } on this server. Burgut needs 80 and 443 for HTTPS. Stop that program, or install with localhost in place of the address."
  fi
}

main() {
  if [ "${1:-}" = --fetch ]; then
    [ $# = 2 ] || fail "Use: bash get.sh --fetch file.tar.gz"
    fetch "$2"; return
  fi
  [ $# = 2 ] || fail "Use: sudo bash get.sh deck.example.com you@example.com   (or localhost in place of the address when you have no domain yet)"
  ! grep -q '^DECK_ADDRESS=' "$HOME_DIR/server/.env" 2> /dev/null || fail "Burgut is already installed in $HOME_DIR. To take a newer version: sudo burgut update"
  # An install that stopped halfway may be run again: its secret is kept. Any other folder there is left alone.
  [ ! -e "$HOME_DIR" ] || [ -f "$HOME_DIR/server/compose.yaml" ] || fail "There is already a $HOME_DIR. Move it away first; this does not overwrite it."
  check "$1"
  WORK="$(mktemp -d)"
  trap 'rm -rf "$WORK"' EXIT
  fetch "$WORK/burgut.tar.gz"
  mkdir "$WORK/in"
  tar -xzf "$WORK/burgut.tar.gz" -C "$WORK/in" --no-same-owner || fail "The release could not be unpacked."
  local top; top="$(find "$WORK/in" -mindepth 2 -maxdepth 3 -path '*/server/compose.yaml' -printf '%h\n' | head -1)"
  [ -n "$top" ] || fail "There is no Burgut in that release."
  top="$(dirname "$top")"
  [ ! -f "$HOME_DIR/server/.env" ] || cp -p "$HOME_DIR/server/.env" "$top/server/.env"
  rm -rf "$HOME_DIR"; mkdir -p "$(dirname "$HOME_DIR")"
  mv "$top" "$HOME_DIR"
  chown -R root:root "$HOME_DIR"; chmod 755 "$HOME_DIR"
  bash "$HOME_DIR/server/install.sh" "$1" "$2"
}

main "$@" # only here, so a download cut off halfway runs nothing
