# Watch servers and websites

- **Servers → Add a server** gives a command to run on that server. It installs a small helper that calls Burgut and opens no port.
- A server starts with **watching only**. Only on that server itself can you allow more: `sudo burgut-helper allow errors logs restart publish`. Name only what you want.
  - `errors`: the server looks for errors in its logs, hides emails, keys, long numbers and network addresses, and sends them grouped. Names and free text cannot be recognised, so do not write them in logs.
  - `logs`: owners can read and search the logs. The server does the searching and Burgut keeps nothing of them.
  - `restart`: owners can restart a service.
  - `publish`: owners can put apps online here. This lets Burgut run any Docker image on the server, so allow it only where that is wanted.
- **Apps** puts a Docker image online, or every service of a Compose file. See below.
  - `shell`: owners can open a command window. This is full control of the server, see below.
- **Websites** asks each address every minute whether it answers.
- **Settings** takes the mail server that sends the alerts, and the storage for backups.
- `sudo burgut` on Burgut's own server shows its commands: let an owner back in who lost every passkey, move to another address, update, back up and restore.

## Alarms

Each server has limits for processor, memory and disk. When one is passed for some minutes, or a server stops calling Burgut, the owners get an email within 5 minutes, and another when it is fine again. Change the limits on the server's page.

## Remove the helper

```
sudo systemctl disable --now burgut-helper
sudo rm -rf /usr/local/lib/burgut /usr/local/bin/burgut-helper /etc/burgut /etc/systemd/system/burgut-helper.service
```

Apps it put online keep running. Their containers are named `vd-…`.
