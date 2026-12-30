#!/bin/bash
# Installs or updates LearnHarness from an unpacked release (scripts/package-linux.sh).
# Run as root from inside it. Data, accounts and settings stay untouched.
set -euo pipefail
((EUID == 0)) || { echo "run as root" >&2; exit 1; }
source_dir=$(cd "$(dirname "$0")/.." && pwd)
version=$(<"$source_dir/VERSION")
[[ $version =~ ^[0-9A-Za-z._-]+$ ]] || { echo "bad version: $version" >&2; exit 1; }
root=/opt/learnharness
target=$root/releases/$version

(cd "$source_dir" && sha256sum --quiet --strict -c SHA256SUMS)
for tool in pkaction chromium claude curl; do command -v "$tool" >/dev/null || { echo "missing: $tool (see docs/self-hosting-linux.md)" >&2; exit 1; }; done
id lh-gateway &>/dev/null || useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin lh-gateway

install -d -m 0755 "$root" "$root/releases"
if [[ $source_dir != "$target" ]]; then
	[[ ! -e $target ]] || { echo "$version is already installed" >&2; exit 1; }
	cp -a --no-preserve=ownership "$source_dir" "$target.partial"
	mv -T -- "$target.partial" "$target"
fi
chmod -R u=rwX,go=rX "$target"

install -d -m 0755 /etc/learnharness
if [[ ! -e /etc/learnharness/gateway.env ]]; then
	printf '%s\n' '# Names this server is opened by, comma-separated (IP addresses need no entry).' 'LH_ALLOWED_HOSTS=' \
		'# Address of the HTTPS reverse proxy. Set LH_HTTPS_ONLY=1 once it works.' 'LH_TRUSTED_PROXIES=' 'LH_HTTPS_ONLY=0' >/etc/learnharness/gateway.env
fi
# Each release brings the units that fit it, also on the way back.
install_units() {
	install -m 0644 "$1"/deploy/learnharness*.{service,timer} /etc/systemd/system/
	install -m 0644 "$1/deploy/50-learnharness.rules" /etc/polkit-1/rules.d/
	systemctl daemon-reload
}
install_units "$target"
install -m 0755 "$target/deploy/set-claude-token.sh" /usr/local/sbin/learnharness-claude-token
install -m 0755 "$target/deploy/update-from-source.sh" /usr/local/sbin/learnharness-update
install -m 0755 "$target/deploy/import-data.sh" /usr/local/sbin/learnharness-import
install -m 0755 "$target/deploy/publish-app-update.sh" /usr/local/sbin/learnharness-publish-app

previous=$(readlink "$root/current" || true)
ln -sfn "releases/$version" "$root/current.new"
mv -T -- "$root/current.new" "$root/current"
systemctl enable --quiet learnharness-gateway.service learnharness-purge.timer
systemctl start learnharness-purge.timer
systemctl restart learnharness-gateway.service

healthy=0
for _ in {1..30}; do
	if curl -fsS -m 2 http://127.0.0.1:3000/auth/health >/dev/null 2>&1; then healthy=1; break; fi
	sleep 1
done
if ((!healthy)); then
	echo "the gateway did not answer" >&2
	if [[ -n $previous && $previous != "releases/$version" ]]; then
		ln -sfn "$previous" "$root/current.new"
		mv -T -- "$root/current.new" "$root/current"
		install_units "$root/$previous"
		systemctl restart learnharness-gateway.service
		systemctl try-restart 'learnharness@*.service'
		echo "went back to $previous" >&2
	fi
	exit 1
fi
systemctl try-restart 'learnharness@*.service'
# Keep the running release and the one before it.
for folder in "$root"/releases/*; do
	name=releases/${folder##*/}
	if [[ $name != "releases/$version" && $name != "$previous" ]]; then rm -rf --one-file-system -- "$folder"; fi
done
echo "LearnHarness $version is running"
