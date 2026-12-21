# How Burgut is meant to be safe

Burgut can restart services, put apps online and, where allowed, open a root command window. Whoever controls it controls those servers. This page says what each part may do, so you can judge the risk and so a report can say which promise broke.

## The parts

```
 Browser (passkey) ──HTTPS──▶ Burgut's server: Caddy ─▶ console (Node, SQLite)
                                                      ▲
                                          HTTPS, the helper calls out
                                                      │
                              Each watched server: helper (one Python file, root, systemd)
```

- **Caddy** is the only program with ports on the internet (80 and 443). It gets the HTTPS certificate.
- **The console** answers the page and the helpers on the servers. It runs without root, on a read-only file system, without Linux capabilities, and **never gets Docker's socket**. It cannot run anything on a server by itself.
- **The helper** runs on each watched server as root under systemd, with a 128 MB memory limit and most of systemd's sandboxing. It **opens no port**: it calls the console every few seconds and asks for work. It does only a fixed list of actions, and checks every name, image and folder it is given.

## Each server decides

A new server is **watching only**: load, disk, service states. More is allowed **only on that server itself**, by root:

```
sudo burgut-helper allow errors logs restart publish shell
```

| Allowed | What an owner of Burgut can then do on that server |
|---|---|
| (nothing) | See processor, memory, disk, network and which services run. |
| `errors` | See error lines from logs, after emails, keys, long numbers and network addresses are hidden. |
| `logs` | Read and search logs. The helper searches; Burgut stores nothing of them. |
| `restart` | Restart a service. |
| `publish` | Run any Docker image there as an app, with backups and timed jobs. **This is close to root on that server**: an image can be anything. |
| `shell` | Open a root command window. **This is root on that server.** |

A server that allows nothing can never be changed from Burgut, even by an owner whose account is stolen. If Burgut itself is taken over, the attacker gets exactly what each server allows, and no more.

## People

- **Passkeys, or a password and an emailed code.** Passwords work only when Burgut can send email, and never alone: six numbers by email follow, which work once, for 10 minutes, with 5 tries. Passwords are kept as scrypt hashes (32 MB, a salt each), must be 12 characters or more and not common. An unknown address and a wrong password get the same answer, in about the same time. Each owner also gets recovery codes once, which give a limited session that can only add a passkey or a password.
- **With email set up, a mailbox is a way in.** "I forgot my password" sends a one-time link, for 30 minutes, to the address on the team; with it and the codes that follow, whoever reads that mailbox can sign in as that person. Protect team mailboxes with two-factor sign-in. A new email address counts only after a link sent to it is opened by the same person, signed in; the old address is told. For the same reason only owners can change the email sender: whoever chooses it reads every code and link Burgut sends.
- **Roles.** Owners can do everything. Everyone else has a role that says what they may see, add, change and remove, in each area, on all or chosen servers and apps. It is checked on the server for every request; what is outside a role answers as if it was not there. See [People, roles and signing in](people.md).
- **A fresh check** (a passkey, or a password and a new code, in the last 5 minutes) is needed for every change on a server and for risky settings: people and roles, mail and storage, putting apps online, updating or removing them, restarts, backups and restores, timed jobs. The command window asks for a passkey every time.
- **Removing a passkey, a new password and a new email address** end the person's other sessions, so a stolen laptop is signed out from another device. **Reset sign-in** on the Team page ends every way in for someone at once and gives them a new invitation.
- **Sessions** end after 30 minutes without use and after 12 hours at most. The cookie is `__Host-`, `HttpOnly`, `Secure` and `SameSite=Strict`.
- **Emails and people without the right to change a thing** get fixed sentences such as "A service does not run as it should". Text that comes from a server (names, errors, output) is shown only on the page, to people whose role may change it, so a server in the wrong hands cannot put a convincing message or link in an email.
- **A restore of Burgut** keeps out everyone removed since the backup was made, and prints who can sign in.
- **Download a backup** in Settings is for owners only, never for a role. It needs a fresh check, runs one at a time and at most six times an hour, is written in the action log, and emails every owner. The file holds everything Burgut knows, but only the backup key opens it; anyone with both the file and the key has all of Burgut's data, so keep them apart.
- **The action log** keeps who did what for a year. Owners get an email when someone is added, a command window opens, and other serious changes happen.
- `sudo burgut owner you@example.com` on Burgut's own server always gives a way back in. Whoever is root there owns Burgut.

## Requests

- Every change is a JSON `POST` and must come from Burgut's own page (its `Origin`). The pages have a strict Content Security Policy: only Burgut's own scripts, no inline scripts, Trusted Types, no framing.
- The helper on each server signs in with a random key of its own (stored only as a hash). One server's key cannot act for another server, and a server can only report about itself and its own apps.
- Request sizes and rates are limited, per person and per server.

## Data

- Burgut keeps graphs, app settings, backup plans, people and the action log in one SQLite file. Emails of people and secret app settings are **encrypted** (AES-256-GCM) with a key made from `DECK_SECRET` in `/opt/burgut/server/.env`.
- **It keeps no logs and no visitor data.** Visits to apps are counted, not recorded.
- **Backups** are encrypted on the server they come from, with a key for each app made from Burgut's backup key. The storage login never leaves Burgut: a server gets a link for each file, only for its own app, only while a backup runs, and each link lasts 15 minutes. So a server in the wrong hands can neither read other servers' backups nor delete its own from the storage. Only Burgut deletes old ones, and it always keeps the newest backup of each of the last 4 weeks, so a server cannot push the older ones out by sending new backups.

## Published apps

- Apps get no folders of the server, no extra rights, `no-new-privileges`, and their own network. Firewall rules stop them from reaching programs on the server itself (apart from its websites) and the address where hosting companies hand out a server's keys.
- Firewall rules stop new connections from apps to private networks (10/8, 172.16/12, 192.168/16, 100.64/10, private IPv6) and to other programs' ports on the server. A timer puts the rules back every minute, and the helper starts no apps or jobs while they are missing.
- They can still reach the internet. A shared server is **not** a wall between strangers: put only images online that you trust.
- Nothing limits how much an app writes to disk. Burgut stops a backup when less than 500 MB is left, and the disk alarm emails you.

## What Burgut does not protect against

- **Root on Burgut's server** owns Burgut, and through it everything the servers allow. Keep that server small, updated and reachable only by SSH keys.
- **Root on a watched server** can lie to Burgut about that server and can read the backups of its own apps.
- **An owner** can do everything every server allows. Give the owner role only to people you would give root to.
- **The images you publish.** Burgut does not scan them.
- **Your mail server and storage company** see what you send them: alert emails, and encrypted backups.

## Downloads

- `get.sh`, `sudo burgut update` and `sudo burgut-helper update` take releases from GitHub over HTTPS and check them against the SHA-256 sum published with the release. That catches a broken or cut-off download. It does not protect against someone who controls the GitHub project itself: whoever can publish a release there can send a new helper to every server that updates. The trust is in GitHub and in the maintainers' accounts, which is why they use two-factor sign-in and releases cannot be changed after publishing.
- Releases are built by GitHub Actions from the tagged code. Only the last step of that job can write, and it runs no code from the project or its libraries.
- **Connecting a server** (`curl …/helper/install.sh | sudo bash`) is the one step that trusts Burgut's own server: that first copy of the helper comes from it. Later updates of the helper come from GitHub, not from Burgut, so a Burgut in the wrong hands cannot use an update to get more than each server allows.

## Things to do after installing

- Let only SSH keys in (`PasswordAuthentication no`), and keep the server updated (`unattended-upgrades` on Ubuntu and Debian).
- Allow on each server only what you need. Leave `shell` off where you do not need it.
- Add a second owner passkey on another device, and keep the recovery codes and the backup key in a password manager.
- Set up a storage for backups in Settings, so Burgut itself is backed up every day.
