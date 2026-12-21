# Burgut

**One page for your own servers.** See how busy they are, read their logs and errors, get an email when something breaks, put apps online with HTTPS, and back them up. It runs on one small server, on any domain you own, and needs nothing from a cloud company. Free and open source.

- **Watch:** processor, memory, disk and network for 30 days, services, logs and log search, errors found in logs, alarms by email, and a check every minute that your websites answer.
- **Publish:** apps from a Docker image or a Compose file, with HTTPS, secret settings, several copies, safe updates and going back with one click.
- **Care:** encrypted backups with tested restore to any S3 storage, timed jobs, and a command window when you want one.
- **Safe by design:** passkeys, or a password with a code by email; roles per server and app. The helper on each server opens no port and does only what that server allows, so even a stolen Burgut account cannot do more there. See [how](docs/security.md).
- **Small:** about 100 MB of memory. Nothing is locked or paid.

## Install

On a Linux server with a domain pointing to it:

```
curl -fsSL https://raw.githubusercontent.com/vahidimilad/burgut/main/get.sh | sudo bash -s -- deck.example.com you@example.com
```

Then open the link it shows and make a passkey. [The install guide](docs/install.md) has the details, what to do without a domain, and how to read the script first.

## Guides

| | |
|---|---|
| [Install](docs/install.md) | What you need, DNS, the first owner, no domain yet |
| [Servers and websites](docs/servers.md) | Connect a server, what it allows, alarms, website checks |
| [Apps and timed jobs](docs/apps.md) | Put a Docker image or Compose file online, update, go back |
| [Backups](docs/backups.md) | Plans, storage, restore, opening a backup by hand |
| [Care for Burgut](docs/care.md) | Update, back up and move Burgut itself, the command window |
| [People and roles](docs/people.md) | Passkeys, passwords, roles, resetting someone's sign-in |
| [Security](docs/security.md) | What each part may do, and what Burgut does not protect against |
| [Working on Burgut](docs/development.md) | Tests, trying it locally, releases |

## Help and security

Questions and bugs: open an issue. A security problem: please report it privately, as [SECURITY.md](SECURITY.md) says.

## Licence

[Apache License 2.0](LICENSE). Use it, change it and share it, also at work.
