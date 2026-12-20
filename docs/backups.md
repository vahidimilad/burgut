# Backups

An app that keeps folders has a **Backups** card on its page. Choose when, and how many to keep.

- **The app stands still while its files are read**, so a database is saved as it was at one moment. Reading 1 GB takes some seconds to a minute. Visitors wait.
- **Each backup is encrypted on the server** and read back before it counts as good.
- **Add a storage in Settings.** Without one the backups are on the same disk as the app and are lost with it. Any storage that speaks S3 works. Once a week a copy is fetched back from there and read to its end.
- **A server never gets the login of the storage.** Burgut gives it a link for each file, so a server in the wrong hands cannot read the backups of others or delete its own from the storage.
- **Save the backup key** somewhere other than your servers. Settings shows it to an owner. Nobody can open a backup without it.
- **Put back** makes a new release with the files of that backup. What is there now is backed up first. If the app does not start with the old files, everything stays as it was. Files changed after the backup are lost, apart from in that last backup.
- If you remove an app but keep its files, they and their backups are there again when you add it under the same name on the same server. Remove it without its files, and Burgut also deletes its backups from the storage.
- **Old backups are deleted by Burgut,** not by the server: it keeps the number you chose plus the newest backup of each of the last 4 weeks. So a server in the wrong hands cannot wipe out older backups by sending new ones.
- **Links for the storage** last 15 minutes and are only for the backup that runs. Set a rule in your storage that deletes unfinished multipart uploads after a day or two (most S3 companies call it a lifecycle rule), so a backup cut off halfway leaves nothing behind.
- Burgut emails you when an app has had no good backup for twice its planned time.
- Burgut stops a backup when less than 500 MB of disk is left, and emails you when a backup fails.

To open a backup without Burgut, put the backup key in `key.txt`. Each app has a key of its own that comes from it. The first line makes it. `FOLDER` is the folder in the storage without `burgut/`, such as `hLSOkdP0Rg/shop`. A backup of Burgut itself needs no first line; use `key.txt`.

```
printf 'burgut app FOLDER' | openssl dgst -sha256 -hmac "$(cat key.txt)" -binary | base64 | tr '+/' '-_' | tr -d '=' > app.txt
openssl enc -d -aes-256-ctr -pbkdf2 -iter 200000 -md sha256 -pass file:app.txt -in FILE.bgt | tar -xz
```
