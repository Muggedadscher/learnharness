#!/bin/bash
# Packs a server release for Linux x64: the standalone build, the sign-in
# gateway, its units and the exact Node it was built and tested with.
# Usage: npm run build && node scripts/build-server.mjs && scripts/package-linux.sh OUTPUT_DIR
set -euo pipefail
cd "$(dirname "$0")/.."
output=${1:?output directory missing}
[[ $(uname -sm) == "Linux x86_64" ]] || { echo "build on Linux x64: native modules belong to the platform" >&2; exit 1; }
[[ $(node -p 'process.versions.node.split(".")[0]') == 26 ]] || { echo "Node 26 required" >&2; exit 1; }
version="$(node -p 'require("./package.json").version')-$(git rev-parse --short=10 HEAD)"
[[ -z $(git status --porcelain --untracked-files=no -- . ':!next-env.d.ts') ]] || { echo "commit your changes first" >&2; exit 1; }
name=learnharness-$version-linux-x64
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/$name/node/bin" "$output"
cp -a .next/standalone "$stage/$name/server"
# One file without dependencies; a source map would only repeat the repository.
mkdir "$stage/$name/gateway"
npx esbuild gateway/main.ts --bundle --platform=node --target=node26 --format=esm --legal-comments=inline \
	--banner:js='import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' --outfile="$stage/$name/gateway/main.js" --log-level=warning
echo '{"type":"module"}' >"$stage/$name/gateway/package.json"
cp -a gateway/fonts "$stage/$name/gateway/fonts"
cp public/fonts/cmunbx.ttf public/fonts/OFL.txt "$stage/$name/gateway/fonts/"
cp -a deploy/linux "$stage/$name/deploy"
cp "$(node -p process.execPath)" "$stage/$name/node/bin/node"
cp LICENSE "$stage/$name/"
echo "$version" >"$stage/$name/VERSION"
(cd "$stage/$name" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >"$stage/sums" && mv "$stage/sums" SHA256SUMS)
tar --owner=0 --group=0 -C "$stage" -c "$name" | xz -T0 >"$output/$name.tar.xz"
(cd "$output" && sha256sum "$name.tar.xz" | tee "$name.tar.xz.sha256")
