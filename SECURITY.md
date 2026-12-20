# Security

Burgut controls servers, so a weakness in it can hand over every server it watches. Thank you for reporting one.

## Report a problem privately

Use **[Report a vulnerability](https://github.com/vahidimilad/burgut/security/advisories/new)** on GitHub (the *Security* tab of this project). Only the maintainers see it. Please do not open a public issue, pull request or discussion about it.

Tell us:

- what an attacker can do, and what they need first (an account? which role? a watched server?);
- the steps or a small script that shows it;
- the version (`sudo burgut status` and the *About* line in Settings).

## What happens next

- We answer within 7 days, and tell you whether we can reproduce it.
- We fix serious problems first and aim to publish a fix within 30 days. We tell you before we publish it.
- The release notes name the problem and thank you by the name you choose, unless you would rather not be named.
- We do not take legal steps against research done in good faith that keeps to your own installation, does not touch other people's data and gives us time to fix it before it is made public.

## Supported versions

Only the newest release gets fixes. Update with `sudo burgut update`, then `sudo burgut-helper update` on each watched server.

## How Burgut is meant to be safe

[docs/security.md](docs/security.md) explains the design: what each part may do, what an owner, a helper or a watched server can reach, and what Burgut does not protect against. A report that breaks one of those promises is a security problem.
