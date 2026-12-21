# Care for Burgut itself

| On Burgut's server | What it does |
|---|---|
| `sudo burgut update new-folder` | Takes a newer version from a folder or `.tar.gz`. It copies the data first. If the new version does not start, the old one comes back with its data. |
| `sudo burgut backup new-folder` | Writes one encrypted file with everything Burgut knows. With a storage in Settings this also happens every day. An owner can also take the same file home from **Settings → Download a backup**, after a fresh check; every owner gets an email when one is taken. |
| `sudo burgut restore file.bgt` | Puts such a file back, also on a new server. It asks for the backup key. Use the same address, because passkeys belong to it. People are also as they were then, so look at the Team page after it. |

After an update, run `sudo burgut-helper update` on each server you watch. It takes the helper from the same GitHub release, never from Burgut, so it works the same for a Burgut you have updated from a folder. For a fork or a server without GitHub: `sudo burgut-helper update burgut-vX.Y.Z.tar.gz`.

## Command window

Off until you allow it on the server itself: `sudo burgut-helper allow errors logs restart publish shell`. An owner can then open a window on the server's page and give commands as root.

Every window asks for a passkey, is written in the action log and is emailed to all owners. It closes after 10 minutes without use, and after 4 hours at most. What you type is not kept. It is for commands that print text; programs that fill the screen, such as nano or top, do not work.

Whoever gets into Burgut as an owner also gets that server. Leave it off where you do not need it.

## The commands

`sudo burgut` shows all of them:

| Command | What it does |
|---|---|
| `sudo burgut owner you@example.com` | A link to come in as an owner, also when every passkey is lost. |
| `sudo burgut address deck.example.com you@example.com` | Moves Burgut to another address. Passkeys belong to one address, so it gives you a link to make a new one. People with a password still sign in with it; invite the others again. |
| `sudo burgut update` | Takes the newest release from GitHub after checking its SHA-256 sum. |
| `sudo burgut status`, `sudo burgut log` | What runs, and its last lines. |
