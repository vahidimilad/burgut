# VueDeck

One page for your own servers: how busy they are, what runs on them, their logs, and an email when something breaks.
It runs on one small server, on any domain you own, and needs nothing from a cloud company.

Not released yet. This version watches servers and websites and puts apps online. Backups and timed jobs come next.

## Install

You need a Linux server (Ubuntu or Debian is easiest) and, best, a domain.

1. Where you bought the domain, add an **A record** for the address you want, such as `deck.example.com`, with the server's IP address. Open ports 80 and 443.
2. Copy this folder to the server, for example to `/opt/vuedeck`, and run:

   ```
   sudo bash /opt/vuedeck/server/install.sh deck.example.com you@example.com
   ```

3. Open the link it shows and make a passkey. HTTPS comes by itself.

No domain yet? Use `localhost` in place of the address. VueDeck is then reachable only through an SSH tunnel; the installer shows how.

## Use

- **Servers → Add a server** gives a command to run on that server. It installs a small helper that calls VueDeck and opens no port.
- A server starts with **watching only**. Only on that server itself can you allow more: `sudo vuedeck-helper allow errors logs restart publish`. Name only what you want.
  - `errors`: the server looks for errors in its logs, hides emails, keys, long numbers and network addresses, and sends them grouped. Names and free text cannot be recognised, so do not write them in logs.
  - `logs`: owners can read and search the logs. The server does the searching and VueDeck keeps nothing of them.
  - `restart`: owners can restart a service.
  - `publish`: owners can put apps online here. This lets VueDeck run any Docker image on the server, so allow it only where that is wanted.
- **Apps** puts a Docker image online, or every service of a Compose file. See below.
- **Websites** asks each address every minute whether it answers.
- **Settings** takes the mail server that sends the alerts.
- `sudo vuedeck` on VueDeck's own server moves it to another address, or lets an owner back in who lost every passkey.

## Put an app online

Build the image on your computer or on GitHub and push it to a registry. VueDeck does not build, because building can use all memory of a small server.

1. **Apps → Add an app.** Give the image, a web address and the settings the app reads. Mark passwords and keys as secret: VueDeck keeps them encrypted and never shows them again.
2. The app's page shows the one DNS record to add for the address. HTTPS comes by itself once the address leads to the server.

- **An update** starts the new release next to the old one and switches only when it works. If it fails, the old one stays and the page shows why. An app with a kept folder stops first, so two copies never write the same files, and comes back if the update fails.
- **Go back** runs an earlier release again: exactly its image, addresses and settings. The last 10 are kept. Files in kept folders do not change.
- **Copies** share the visitors. 0 copies pauses the app.
- **Apps cannot touch the server:** they get no folders of it, no extra rights and only their own network. Services of one Compose file share a network and reach each other by name. Apps can still reach the internet, but not the programs of the server itself, apart from its websites. Nothing limits how much an app writes to the disk, so watch the disk alarm. Put only images online that you trust: a shared server is not a wall between strangers.
- **The firewall rules for that** are set when the helper starts. If another tool replaces the server's rules, run `sudo systemctl restart vuedeck-helper`. The journal (`journalctl -u vuedeck-helper`) shows when they could not be set.
- **Rare status codes** of an app, such as 499 or 299, reach visitors as the plain one of their kind (400, 200).
- **Numbers:** visits, failed answers and time to answer for each app, and processor, memory, network and restarts for each service, for 30 days. Visits are counted, not recorded: no visitor addresses or pages.
- **Emails** when an app is offline, some copies do not work, more than 5% of the answers fail, or something runs out of memory.

## How it is built

| Folder | What |
|---|---|
| `console/` | The page and what answers it. Node, SQLite, three libraries. No Docker access. |
| `helper/` | The program on each watched server. One Python file without libraries. |
| `server/` | Docker Compose, Caddy and the installer. |

Tests: `cd console && npm ci && npm test`, and `python3 helper/test_helper.py` on Linux.
