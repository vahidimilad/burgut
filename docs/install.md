# Install Burgut

## What you need

- A Linux server with systemd and x86_64 or arm64. Ubuntu 24.04 and Debian 13 are tested; other recent Linux with Docker 25 or newer should work.
- At least 1 GB of memory and 3 GB of free disk. Burgut itself uses about 100 MB of memory.
- Best, a domain or subdomain you own, such as `deck.example.com`. Any company that sells domains works.

Burgut does not need its own server, but it is safest on one: whoever controls that server controls Burgut, and through it what your servers allow.

## 1. Point the address to the server

Where you bought the domain, add an **A record** for the address you want (such as `deck` in `example.com`) with the server's IPv4 address. Add an **AAAA record** too if the server has IPv6. Some minutes later the address leads to the server.

Open ports **80** and **443** in the hosting company's firewall, if it has one. HTTPS comes by itself through Let's Encrypt.

On the server itself, the installer switches on the firewall (ufw) when it is there and off: only SSH, 80 and 443 come in. It lets in the port SSH really listens on before it switches the firewall on, and leaves it off when it cannot, so you are not locked out. A firewall that is already on is left as it is; it must let in 80/tcp and 443. Docker publishes 80 and 443 past ufw by itself, so those two always come in while Burgut runs.

## 2. Install

Log in to the server with SSH and run:

```
curl -fsSL https://raw.githubusercontent.com/vahidimilad/burgut/main/get.sh | sudo bash -s -- deck.example.com you@example.com
```

Would you rather read it first?

```
curl -fsSLO https://raw.githubusercontent.com/vahidimilad/burgut/main/get.sh
less get.sh
sudo bash get.sh deck.example.com you@example.com
```

It checks the server, takes the newest release from GitHub, checks that it arrived whole (SHA-256), installs Docker if needed, puts Burgut in `/opt/burgut` and starts it. Then it shows a link for `you@example.com`.

## 3. Make your passkey

Open the link within 48 hours and make a passkey: with your phone, a security key, or your computer's password manager. You are the first owner. Save the recovery codes it shows in a password manager.

Then:

- **Settings → Mail** takes a mail server (SMTP) for the alarms. Without it you get no emails.
- **Settings → What Burgut emails** says which emails go right away, which wait for a summary with the list attached as a text file, and which are off. You can also set a highest number of emails a month.
- **Settings → Backups** takes an S3 storage. Without it, backups stay on the same disk.
- **Servers → Add a server** connects the servers you want to watch. See [servers.md](servers.md).

## No domain yet

Use `localhost` in place of the address:

```
curl -fsSL https://raw.githubusercontent.com/vahidimilad/burgut/main/get.sh | sudo bash -s -- localhost you@example.com
```

Burgut is then reachable only from the server itself. On your own computer, run `ssh -L 8790:localhost:8790 you@your-server` and leave it open, then open the link in your browser. Passkeys do not work on a bare IP address, so Burgut is never opened to the internet that way. Move to a domain later with `sudo burgut address deck.example.com you@example.com`.

## Without the one-line install

Download `burgut-vX.Y.Z.tar.gz` and its `.sha256` from the [releases](https://github.com/vahidimilad/burgut/releases), check it with `sha256sum -c burgut-vX.Y.Z.tar.gz.sha256`, unpack it to `/opt/burgut` and run `sudo bash /opt/burgut/server/install.sh deck.example.com you@example.com`.

## When something goes wrong

| What you see | What to do |
|---|---|
| "… does not exist yet" | The A record is missing or not there yet. Wait some minutes and run it again. |
| "Another program already uses port 80 / 443" | Another web server runs. Stop it, or put Burgut on its own server. |
| The page does not open, or no HTTPS | Ports 80 and 443 are closed somewhere, or the address leads to another server. `sudo burgut log` shows what Caddy says. |
| You lost every passkey | `sudo burgut owner you@example.com` on the server gives a new link. |

## Remove Burgut

```
cd /opt/burgut/server && sudo docker compose down -v
sudo rm -rf /opt/burgut /opt/burgut.before /var/lib/burgut /usr/local/bin/burgut
```

`down -v` deletes Burgut's data. Make a backup first if you may want it again.
