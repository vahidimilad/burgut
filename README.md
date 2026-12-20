# VueDeck

One page for your own servers: how busy they are, what runs on them, their logs, and an email when something breaks.
It runs on one small server, on any domain you own, and needs nothing from a cloud company.

Not released yet. This version watches servers and websites, puts apps online, backs them up and runs timed jobs.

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
  - `shell`: owners can open a command window. This is full control of the server, see below.
- **Websites** asks each address every minute whether it answers.
- **Settings** takes the mail server that sends the alerts, and the storage for backups.
- `sudo vuedeck` on VueDeck's own server shows its commands: let an owner back in who lost every passkey, move to another address, update, back up and restore.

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

## Backups

An app that keeps folders has a **Backups** card on its page. Choose when, and how many to keep.

- **The app stands still while its files are read**, so a database is saved as it was at one moment. Reading 1 GB takes some seconds to a minute. Visitors wait.
- **Each backup is encrypted on the server** and read back before it counts as good.
- **Add a storage in Settings.** Without one the backups are on the same disk as the app and are lost with it. Any storage that speaks S3 works. Once a week a copy is fetched back from there and read to its end.
- **A server never gets the login of the storage.** VueDeck gives it a link for each file, so a server in the wrong hands cannot read the backups of others or delete its own from the storage.
- **Save the backup key** somewhere other than your servers. Settings shows it to an owner. Nobody can open a backup without it.
- **Put back** makes a new release with the files of that backup. What is there now is backed up first. If the app does not start with the old files, everything stays as it was. Files changed after the backup are lost, apart from in that last backup.
- If you remove an app but keep its files, they are there again when you add it under the same name on the same server.
- VueDeck stops a backup when less than 500 MB of disk is left, and emails you when a backup fails.

To open a backup without VueDeck, put the backup key in `key.txt`. Each app has a key of its own that comes from it. The first line makes it. `FOLDER` is the folder in the storage without `vuedeck/`, such as `hLSOkdP0Rg/shop`. A backup of VueDeck itself needs no first line; use `key.txt`.

```
printf 'vuedeck app FOLDER' | openssl dgst -sha256 -hmac "$(cat key.txt)" -binary | base64 | tr '+/' '-_' | tr -d '=' > app.txt
openssl enc -d -aes-256-ctr -pbkdf2 -iter 200000 -md sha256 -pass file:app.txt -in FILE.vdb | tar -xz
```

## Timed jobs

A job runs a command in a container of its own, with the image, settings, folders and limits of its app. It can run every few minutes, hour, day, week or month, for up to 6 hours. Its last 20 runs are kept, with the last lines they wrote. Secret settings are hidden in those lines. You get an email when a job fails. A job never runs twice at the same time.

A job counts as failed when its command ends with a code other than 0. In `a | b` only the code of `b` counts, so write the steps apart when `a` matters.

## Command window

Off until you allow it on the server itself: `sudo vuedeck-helper allow errors logs restart publish shell`. An owner can then open a window on the server's page and give commands as root.

Every window asks for a passkey, is written in the action log and is emailed to all owners. It closes after 10 minutes without use, and after 4 hours at most. What you type is not kept. It is for commands that print text; programs that fill the screen, such as nano or top, do not work.

Whoever gets into VueDeck as an owner also gets that server. Leave it off where you do not need it.

## Care for VueDeck itself

| On VueDeck's server | What it does |
|---|---|
| `sudo vuedeck update new-folder` | Takes a newer version from a folder or `.tar.gz`. It copies the data first. If the new version does not start, the old one comes back with its data. |
| `sudo vuedeck backup new-folder` | Writes one encrypted file with everything VueDeck knows. With a storage in Settings this also happens every day. |
| `sudo vuedeck restore file.vdb` | Puts such a file back, also on a new server. It asks for the backup key. Use the same address, because passkeys belong to it. People are also as they were then, so look at the Team page after it. |

After an update, run `sudo vuedeck-helper update` on each server you watch.

## How it is built

| Folder | What |
|---|---|
| `console/` | The page and what answers it. Node, SQLite, three libraries. No Docker access. |
| `helper/` | The program on each watched server. One Python file without libraries. |
| `server/` | Docker Compose, Caddy and the installer. |

Tests: `cd console && npm ci && npm test`, and `python3 helper/test_helper.py` on Linux.
