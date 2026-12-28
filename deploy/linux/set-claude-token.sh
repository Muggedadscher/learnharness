#!/bin/bash
# Stores the token of `claude setup-token` for every account instance.
# It is read from the terminal, so it never lands in the shell history.
set -euo pipefail
((EUID == 0)) || { echo "run as root" >&2; exit 1; }
read -rsp "Token von 'claude setup-token' einfügen: " token
echo
[[ $token =~ ^[A-Za-z0-9_.-]{40,}$ ]] || { echo "Das sieht nicht wie ein Token aus. Nichts geändert." >&2; exit 1; }
umask 077
printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$token" >/etc/learnharness/claude.env.new
mv -T -- /etc/learnharness/claude.env.new /etc/learnharness/claude.env
systemctl try-restart 'learnharness@*.service'
echo "Gespeichert."
