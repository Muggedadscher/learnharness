#!/bin/bash
# Moves one deleted account's data aside. purge-removed.sh deletes it after 30 days.
set -euo pipefail
id=${1:?account id missing}
[[ $id =~ ^a[0-9a-f]{10}$ ]] || { echo "not an account id: $id" >&2; exit 1; }
if systemctl is-active --quiet "learnharness@$id.service"; then echo "account $id is still running" >&2; exit 1; fi
data=/var/lib/private/learnharness/$id
removed=/var/lib/learnharness-removed
install -d -m 0700 "$removed"
if [[ -d $data ]]; then mv -T -- "$data" "$removed/$id-$(date +%s)"; fi
if [[ -L /var/lib/learnharness/$id ]]; then rm -- "/var/lib/learnharness/$id"; fi
