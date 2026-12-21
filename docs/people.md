# People, roles and signing in

## Signing in

Everyone can sign in with a **passkey**: the fingerprint, face, PIN or security key of their device. Nothing to remember, and nothing that can be guessed or caught by a fake page.

When Burgut can send email (Settings → Email), people can also use a **password**. A password alone never lets anyone in: after it, Burgut emails six numbers, and they work once, for 10 minutes, with at most 5 tries. Without an email sender, passwords are off and only passkeys work.

- **Passwords** are at least 12 characters. Common ones, ones made of a common word and numbers, keyboard rows and ones with the email address in them are refused. A few unrelated words work well.
- **Forgot your password?** "I forgot my password" on the sign-in page emails a link. It works once, for 30 minutes, and signs you out everywhere. The page gives the same answer whether or not the address is on the team.
- **Your sign-in** page lets each person add and remove passkeys, set, change or remove a password, and change their email address. A new address counts once a link sent to it is opened, within an hour, while signed in as the same person. The old address gets a note both times, and other devices are signed out.
- **Owners** also get 8 recovery codes. Each lets them in once, with a session that can only add a passkey or a password.
- **Too many tries** wait: 10 wrong passwords for one address, or 20 from one network, in 15 minutes; 5 codes an hour for one person.

## Before a serious step

Changes on servers, putting apps online, backups, restores, timed jobs, people and settings need a check in the last 5 minutes: a passkey, or the password and a new code. Burgut asks by itself when it is needed. The command window asks for a passkey every time.

## Roles

**Owners** may do everything, also the command window, recovery codes and the backup key. Give this only to people you would give root to.

Everyone else has one **role**, made on the Team page. A role says, for each area, what its people may do:

| Area | See | Add | Change | Remove |
|---|---|---|---|---|
| Servers and their services | graphs, services | connect a server | rename, connect again, restart services | remove a server |
| Apps | apps, releases | put an app online | update, go back, settings | remove an app |
| Logs and errors | read and search logs, errors | | mark errors solved or ignored | |
| Backups | backups and plans | back up now | plans, restore | |
| Timed jobs | jobs and their runs | add a job | change and run a job | remove a job |
| Alarm limits and websites | website checks | add a website | alarm limits, change a website | remove a website |
| Team and roles | people, roles, action log | invite | roles, give a role, reset someone's sign-in | remove people, take back invitations |
| Settings | email and storage | | owners only | owners only |

And **where**: on all servers or chosen ones, and all apps on those servers or chosen apps. For example, a developer may change one app and see its backups; support may read logs on every server and nothing else.

- Anything a role may add, change or remove, it may also see.
- People see only what their role covers. Something outside it answers as if it was not there.
- Secret app settings and the output of jobs reach only people who may change them.
- Only owners change the email sender and the storage for backups: whoever picks the email sender reads every code and link Burgut sends, so could sign in as anyone. A role can only see these settings.
- A new email address that is already on the team, or waiting in an invitation, is refused without saying so: only that address gets a note.
- Nobody can give more than their own role holds, change their own role, or touch someone whose role is bigger. Only owners invite or reset owners. A role change counts at once.
- Alarm emails go to the owners and to each person whose role covers what broke, unless they turned them off on "Your sign-in". Security emails always go to the owners.

## Resetting someone's sign-in

When someone lost their devices, or they may be in the wrong hands, use **Reset sign-in** on the Team page (Team: Change). Their passkeys, password, recovery codes and sessions stop working at once, and a new invitation, for 48 hours and with the same role, is emailed to them. You see the link only when Burgut cannot send email: then give it to them yourself. It is written in the action log.

## Invitations

An invitation link works once, for 48 hours. Whoever opens it joins with a passkey or, when email is set up, a password. Send it only to that person.
