#!/bin/bash
# Builds one commit as an unprivileged user and installs it.
# Usage: learnharness-update REPOSITORY FULL_COMMIT
set -euo pipefail
((EUID == 0)) || { echo "run as root" >&2; exit 1; }
repository=${1:?repository address missing} commit=${2:?commit missing}
[[ $repository =~ ^https://[A-Za-z0-9./_-]+$ ]] || { echo "bad repository address" >&2; exit 1; }
[[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "give the full commit, not a branch" >&2; exit 1; }
node=26.15.1
node_sha=382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae
free=$(awk '/MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)
((free >= 4500)) || { echo "the build needs about 5 GB of memory, $free MB are available" >&2; exit 1; }

id lh-build &>/dev/null || useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin lh-build
work=$(mktemp -d /var/tmp/learnharness-build.XXXXXXXX)
trap 'rm -rf --one-file-system -- "$work"' EXIT
chown lh-build: "$work"
cat >"$work/build.sh" <<'BUILD'
set -euo pipefail
work=$1 repository=$2 commit=$3 node=$4 node_sha=$5
cd "$work"
curl -fsSL -o node.tar.xz "https://nodejs.org/dist/v$node/node-v$node-linux-x64.tar.xz"
echo "$node_sha  node.tar.xz" | sha256sum --quiet --strict -c
mkdir node && tar xJf node.tar.xz -C node --strip-components=1
git init -q source && cd source
git fetch -q --depth 1 "$repository" "$commit"
git checkout -q FETCH_HEAD
[[ $(git rev-parse HEAD) == "$commit" ]]
npm ci --no-audit --no-fund
npm run plugins:setup
npm run build
node scripts/build-server.mjs
scripts/package-linux.sh "$work/out"
mkdir "$work/release" && tar xf "$work"/out/*.tar.xz -C "$work/release"
BUILD
# npm runs install scripts of packages, so none of this happens as root.
setpriv --reuid=lh-build --regid=lh-build --clear-groups --no-new-privs env -i HOME="$work" PATH="$work/node/bin:/usr/bin:/bin" LANG=C.UTF-8 NEXT_TELEMETRY_DISABLED=1 \
	bash "$work/build.sh" "$work" "$repository" "$commit" "$node" "$node_sha" </dev/null
release=("$work"/release/learnharness-*)
[[ ${#release[@]} == 1 && -f ${release[0]}/deploy/install.sh ]] || { echo "the build left no release" >&2; exit 1; }
"${release[0]}/deploy/install.sh"
