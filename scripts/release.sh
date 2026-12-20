#!/usr/bin/env bash
# Prepares a release on your computer: bash scripts/release.sh 1.2.3
# It writes the version into the code, runs the tests, commits and tags. Then push: git push && git push origin v1.2.3
# With --pack it only writes dist/burgut-vX.tar.gz and its .sha256 from the last commit, to try a release out.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${1:-}" = --pack ]; then
  v="v$(sed -n 's/^VERSION = .\([0-9.]*\).$/\1/p' helper/helper.py)"; mkdir -p dist
  git archive --format=tar.gz --prefix=burgut/ -o "dist/burgut-$v.tar.gz" HEAD
  (cd dist && sha256sum "burgut-$v.tar.gz" > "burgut-$v.tar.gz.sha256")
  echo "dist/burgut-$v.tar.gz"; exit 0
fi
v="${1:-}"
[[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Use: bash scripts/release.sh 1.2.3"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Commit or put away your changes first."; exit 1; }
grep -q "^## v$v$" CHANGELOG.md || { echo "Write what changed under \"## v$v\" in CHANGELOG.md first."; exit 1; }
sed -i "s/^VERSION = '[0-9.]*'/VERSION = '$v'/" helper/helper.py
(cd console && npm version --no-git-tag-version --allow-same-version "$v" > /dev/null && npm test)
python3 helper/test_helper.py
git commit -qam "Burgut v$v"
git tag -a "v$v" -m "Burgut v$v"
echo "Tagged v$v. Publish it with: git push && git push origin v$v"
