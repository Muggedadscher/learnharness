#!/bin/bash
# Builds, signs, notarizes and checks the Mac app for one own server.
# Usage: scripts/build-connected-mac.sh https://learn.example.org VERSION
# VERSION must rise with every build: release 0.9.3 gives 0.9.301, 0.9.302, …
set -euo pipefail
cd "$(dirname "$0")/.."
export LH_APP_SERVER=${1:?server address missing} LH_APP_VERSION=${2:?version missing}
[[ $(uname -sm) == "Darwin arm64" ]] || { echo "build on a Mac with Apple silicon" >&2; exit 1; }
[[ -z $(git status --porcelain --untracked-files=no -- . ':!next-env.d.ts') ]] || { echo "commit your changes first" >&2; exit 1; }
output=dist/connected-$LH_APP_VERSION
[[ ! -e $output ]] || { echo "$output already exists" >&2; exit 1; }

rm -rf .next/standalone
npm run build
node scripts/smoke-provider-runtime.mjs
node scripts/build-server.mjs
node scripts/smoke-server.mjs
APPLE_KEYCHAIN_PROFILE=${APPLE_KEYCHAIN_PROFILE:-LH_NOTARY} npx electron-builder --mac --arm64 --publish never \
	--config electron-builder.connected.cjs -c.directories.output="$output"

zip=$output/LearnHarness-$LH_APP_VERSION-arm64-mac.zip
if unzip -Z1 "$zip" | grep -q '/\._'; then echo "$zip carries ._ files, macOS would block the app" >&2; exit 1; fi
# Check what other Macs get, unpacked both ways.
check=$(mktemp -d)
trap 'rm -rf -- "$check"' EXIT
unzip -q "$zip" -d "$check/unzip"
ditto -xk "$zip" "$check/ditto"
for app in "$check"/*/LearnHarness.app; do
	codesign --verify --deep --strict "$app"
	xcrun stapler validate -q "$app"
	spctl --assess --type execute "$app"
done
mkdir "$output/publish"
mv "$zip" "$output/latest-mac.yml" "$output/publish/"
echo "Ready for learnharness-publish-app: $output/publish"
