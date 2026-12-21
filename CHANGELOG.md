# Changes

## v0.7.0

- **What Burgut emails:** owners choose in Settings, for each kind of email, whether it goes right away, waits for one summary email, or is off: problems and when they are over, errors found in the logs, security notices, and sign-in codes and links. The summary comes every few hours, every day at the hours you choose, or once a week, with the full list attached as a text file. No summary is sent when there is nothing to tell. One server can differ from the rest.
- **Monthly limit:** an optional highest number of emails a month. At the limit, alarms wait for the first summary of the next month, and the Overview page says so. Sign-in emails are never held back.
- **New installs** send errors found in the logs as a daily summary, and everything else right away. An update changes errors to the daily summary too: choose "Right away" in Settings to keep the old way.
- **Sign-in emails off** makes passwords stop working, so everyone signs in with a passkey. Only an owner who has a passkey can turn them off.

## v0.6.1

- **Download a backup:** owners can take an encrypted backup of Burgut home from Settings, after a fresh check. One at a time, at most six an hour, written in the action log, and every owner gets an email. It is the same file `sudo burgut restore` takes, and it opens only with the backup key.
- **Firewall:** a new install switches on ufw when the server has it and it is off, letting in only SSH (the port it really listens on), 80 and 443. It never switches it on without an SSH rule in place, and leaves a firewall that is already on as it is.

## v0.6.0

- **Roles:** owners, and roles the team makes, each saying what its people may see, add, change and remove in each area, on all or chosen servers and apps. Lists show only what a role covers. Old viewers keep what they had, as the role "Viewer". Alarm emails go to everyone whose role covers what broke, and each person can turn them off.
- **Passwords:** when Burgut can send email, anyone can sign in with a password and six numbers sent by email, join with a password, and choose a new password with an emailed link when they forgot it. A password and a new code also count as the check before serious steps.
- **People:** change your own email address (with a link to the new one), and reset someone's sign-in, which ends their passkeys, password and sessions and emails a new invitation to them only.
- **Settings:** only owners change the email sender and the storage for backups; roles can see them.
- **Safety:** apps on Burgut's own server cannot reach Burgut through Caddy. `burgut update` restarts Caddy so a changed Caddyfile counts.

## v0.5.0

The first public version.

- **Watch:** servers' processor, memory, disk and network for 30 days, service states, logs and log search, errors found in logs and grouped, alarms by email, and a check every minute that websites answer.
- **Publish:** apps from a Docker image or a Compose file, with HTTPS on any domain, secret settings, several copies, safe updates, going back to an earlier release, limits, numbers and emails.
- **Care:** encrypted backups with tested restore and a copy in S3 storage, timed jobs, a command window (off unless allowed on the server itself), and safe updates, backups and restore of Burgut itself.
- **Access:** passkeys only, owners and helpers, a fresh passkey for risky actions, an action log.
