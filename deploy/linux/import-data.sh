#!/bin/bash
# Gives one account the learning data of a desktop app: sessions, graph and
# settings. The archive holds the content of the app's "data" folder; make it
# while the app is closed. What the account had before is set aside, not deleted.
set -euo pipefail
((EUID == 0)) || { echo "run as root" >&2; exit 1; }
id=${1:-} archive=${2:-}
[[ $id =~ ^a[0-9a-f]{10}$ && -f $archive ]] || { echo "usage: learnharness-import ACCOUNT_ID ARCHIVE.tar.gz" >&2; exit 1; }
home=/var/lib/private/learnharness/$id
unit=learnharness@$id.service
[[ -d $home ]] || { echo "account $id has never been opened" >&2; exit 1; }

# Only plain files and folders inside the archive: no links, no way out.
entries=$(tar -tzvf "$archive")
if grep -qv '^[-d]' <<<"$entries"; then echo "the archive contains links or special files" >&2; exit 1; fi
incoming=$(mktemp -d "$home/import.XXXXXX")
trap 'rm -rf -- "$incoming"' EXIT
tar -xzf "$archive" -C "$incoming" --no-same-owner --no-same-permissions --exclude='._*' --exclude='.DS_Store'
[[ -d $incoming/chats && -d $incoming/graph ]] || { echo "the archive has no chats and graph folders at its top" >&2; exit 1; }
# Speech models fit the machine they were fetched for; provider keys never belong here.
rm -rf -- "$incoming/dictation" "$incoming/debug" "$incoming/auth.json"
chown -R --reference="$home" -- "$incoming"
chmod -R u=rwX,go= -- "$incoming"

running=0
if systemctl is-active --quiet "$unit"; then running=1; systemctl stop "$unit"; fi
before=$home/data-before-import-$(date +%s)
if [[ -e $home/data ]]; then mv -T -- "$home/data" "$before"; fi
mv -T -- "$incoming" "$home/data"
trap - EXIT
if ((running)); then systemctl start "$unit"; fi
echo "imported $(find "$home/data/chats" -maxdepth 1 -name '*.json' | wc -l) session files; the data before it: $before"
