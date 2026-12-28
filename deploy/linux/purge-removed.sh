#!/bin/bash
# The name carries the day of removal; file times inside belong to the account.
set -euo pipefail
shopt -s nullglob
limit=$(($(date +%s) - 30 * 24 * 60 * 60))
for folder in /var/lib/learnharness-removed/a*; do
	[[ $folder =~ /a[0-9a-f]{10}-([0-9]{10})$ && -d $folder && ! -L $folder ]] || continue
	if ((BASH_REMATCH[1] < limit)); then rm -rf --one-file-system -- "$folder"; echo "deleted $folder"; fi
done
