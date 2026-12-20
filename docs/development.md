# Working on Burgut

| Folder | What |
|---|---|
| `console/` | The page and what answers it. Node, SQLite, three libraries. No Docker access. |
| `helper/` | The program on each watched server. One Python file without libraries. |
| `server/` | Docker Compose, Caddy and the installer. |

Tests: `cd console && npm ci && npm test`, and `python3 helper/test_helper.py` on Linux.

## Try it on your computer

You need Docker. Burgut runs at `localhost` without HTTPS:

```
sudo bash server/install.sh localhost you@example.com
```

Passkeys work on `http://localhost`. Open the link it shows.

## Make a release

1. Write what changed under `## vX.Y.Z` in `CHANGELOG.md` and commit it.
2. `bash scripts/release.sh X.Y.Z` writes the version into the code, runs the tests, commits and tags.
3. `git push && git push origin vX.Y.Z`. GitHub then tests again and publishes `burgut-vX.Y.Z.tar.gz` with its `.sha256`, which `get.sh` and `sudo burgut update` take.

`bash scripts/release.sh --pack` only writes that file from the last commit, to try an install out: `sudo BURGUT_FILE=dist/burgut-vX.Y.Z.tar.gz bash get.sh localhost you@example.com`.

## Settings of the GitHub project

Turn these on once, before the first release:

- **Security → Private vulnerability reporting**, so [SECURITY.md](../SECURITY.md) works.
- **Settings → General → Releases → Immutable releases**, so a published release and its files can never be swapped.
- **Rules → New tag ruleset** for `v*`: only maintainers may create tags, nobody may move or delete them.
- **Two-factor sign-in** for every maintainer account.
