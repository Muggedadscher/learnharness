#!/bin/bash
# Offers a new version of the Mac app to signed-in devices.
# Usage: learnharness-publish-app FOLDER   (from scripts/build-connected-mac.sh)
set -euo pipefail
((EUID == 0)) || { echo "run as root" >&2; exit 1; }
source_dir=${1:?folder with latest-mac.yml missing}
target=/opt/learnharness/app-updates
field() { sed -nE "s/^(  - |    )?$1: '?([^']*)'?\$/\\2/p" "$work/latest-mac.yml"; }
number() { awk -F. '{printf "%06d%06d%06d", $1, $2, $3}' <<<"$1"; }

install -d -m 0755 "$target"
work=$(mktemp -d "$target/.new.XXXXXXXX")
trap 'rm -rf --one-file-system -- "$work"' EXIT
# Everything below checks and installs this copy, not files that could still change.
cp --no-preserve=all -- "$source_dir/latest-mac.yml" "$work/"
version=$(field version | head -n1)
[[ $version =~ ^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$ ]] || { echo "bad version in latest-mac.yml" >&2; exit 1; }
zip=LearnHarness-$version-arm64-mac.zip
[[ $(field url) == "$zip" && $(field path) == "$zip" ]] || { echo "latest-mac.yml must name only $zip" >&2; exit 1; }
cp --no-preserve=all -- "$source_dir/$zip" "$work/"
sum=$(openssl dgst -sha512 -binary "$work/$zip" | base64 -w0)
# The list holds the sum twice: in files and in the older single field.
[[ $(field sha512 | sort -u) == "$sum" && $(field size) == "$(stat -c %s "$work/$zip")" ]] || { echo "$zip does not match latest-mac.yml" >&2; exit 1; }

previous=
if [[ -e $target/latest-mac.yml ]]; then
	previous=$(sed -nE 's/^version: ([0-9.]+)$/\1/p' "$target/latest-mac.yml")
	[[ $(number "$version") > $(number "$previous") ]] || { echo "$version is not newer than $previous" >&2; exit 1; }
fi
chmod 0644 "$work"/*
mv -T -- "$work/$zip" "$target/$zip"
mv -T -- "$work/latest-mac.yml" "$target/latest-mac.yml"
# A download of the version before may still be running.
for file in "$target"/LearnHarness-*.zip; do
	name=${file##*/}
	if [[ $name != "$zip" && $name != "LearnHarness-$previous-arm64-mac.zip" ]]; then rm -f -- "$file"; fi
done
echo "LearnHarness $version is available to signed-in Macs"
