# Put apps online

Build the image on your computer or on GitHub and push it to a registry. Burgut does not build, because building can use all memory of a small server.

1. **Apps → Add an app.** Give the image, a web address and the settings the app reads. Mark passwords and keys as secret: Burgut keeps them encrypted and never shows them again.
2. The app's page shows the one DNS record to add for the address. HTTPS comes by itself once the address leads to the server.

- **An update** starts the new release next to the old one and switches only when it works. If it fails, the old one stays and the page shows why. An app with a kept folder stops first, so two copies never write the same files, and comes back if the update fails.
- **Go back** runs an earlier release again: exactly its image, addresses and settings. The last 10 are kept. Files in kept folders do not change.
- **Copies** share the visitors. 0 copies pauses the app.
- **Apps cannot touch the server:** they get no folders of it, no extra rights and only their own network. Services of one Compose file share a network and reach each other by name. Apps can reach the internet, but not the programs of the server itself (apart from its websites), not other apps, and not private networks (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, the cloud metadata address, and private IPv6). So an app cannot reach a database that another program published on the server, or a server on your hosting company's private network. Nothing limits how much an app writes to the disk, so watch the disk alarm. Put only images online that you trust: a shared server is not a wall between strangers.
- **The firewall rules for that** are checked and put back every minute by `burgut-guard.timer`. If they are not in place, the server starts no apps or jobs, and Burgut shows a problem. `sudo systemctl status burgut-guard` shows why.
- **Rare status codes** of an app, such as 499 or 299, reach visitors as the plain one of their kind (400, 200).
- **Numbers:** visits, failed answers and time to answer for each app, and processor, memory, network and restarts for each service, for 30 days. Visits are counted, not recorded: no visitor addresses or pages.
- **Emails** when an app is offline, some copies do not work, more than 5% of the answers fail, or something runs out of memory.

## Timed jobs

A job runs a command in a container of its own, with the image, settings, folders and limits of its app. It can run every few minutes, hour, day, week or month, for up to 6 hours. Its last 20 runs are kept, with the last lines they wrote. Secret settings are hidden in those lines. You get an email when a job fails. A job never runs twice at the same time.

A job counts as failed when its command ends with a code other than 0. In `a | b` only the code of `b` counts, so write the steps apart when `a` matters.
