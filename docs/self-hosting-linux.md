# LearnHarness on a Linux server with several accounts

One server, reached by phone and computers over a browser or the desktop app (**Connect to Server…**). Every account has its own LearnHarness: its own process, Linux user, sessions, graph, settings and uploads.

```
phone, Mac ── HTTPS proxy ── gateway :3000 ──┬─ learnharness@a… 127.0.0.1:41000
                             (sign-in)       └─ learnharness@a… 127.0.0.1:41001
```

- The **gateway** ([`gateway/`](../gateway/)) is the only open port. It keeps accounts and signed-in devices, answers `/auth/*` and passes everything else to the signed-in account's instance.
- An instance accepts only requests that carry its secret (`LH_GATEWAY_SECRET`), for pages and API alike. Other processes on the server cannot read it over the loopback interface.
- The gateway has no root rights. A polkit rule lets it start and stop account instances and nothing else.
- Community plugins are off (`LH_COMMUNITY_PLUGINS=0`), because they are code that runs on the server. If every account is yours, you can turn them on: `systemctl edit learnharness@.service`, add `[Service]` and `Environment=LH_COMMUNITY_PLUGINS=1`, then `systemctl restart 'learnharness@*'`.

## Install

Debian 13, x64. As root:

1. Install `polkitd`, `chromium`, `curl`, `git`, `xz-utils` and [Claude Code from its stable apt channel](https://code.claude.com/docs/en/setup#install-with-linux-package-managers).
2. Build and install one exact commit. The build runs as its own Linux user and needs about 5 GB of memory for a few minutes; running needs far less. The installer checks every file, starts the gateway, and goes back to the previous release if the gateway does not answer:

   ```bash
   deploy/linux/update-from-source.sh https://github.com/OWNER/learnharness COMMIT
   ```

   A release packed elsewhere works too: unpack it and run its `deploy/install.sh`.

3. Open `http://SERVER:3000` in the home network and create the first account. It manages the others. Setup closes after that and is never offered to a public address.
4. Claude: run `claude setup-token`, then `/usr/local/sbin/learnharness-claude-token` (`pct enter` leaves that folder out of the search path) and paste the token. It belongs to one person's subscription and lasts one year. New accounts then start with Claude Code turned on; in older ones, turn it on under **Settings → Providers**.
5. Optional: web search for every account. Put `TAVILY_API_KEY=…` into `/etc/learnharness/keys.env` (mode `0600`) and run `systemctl restart 'learnharness@*'`.

Update: `/usr/local/sbin/learnharness-update REPOSITORY COMMIT`. The release before it stays in `/opt/learnharness/releases`.

## HTTPS

Dictation and the clipboard need HTTPS. The proxy must pass the original `Host` and append to `X-Forwarded-For`, and set `X-Forwarded-Proto`. Then set in `/etc/learnharness/gateway.env`:

| Setting | Value |
| --- | --- |
| `LH_ALLOWED_HOSTS` | The public name. |
| `LH_TRUSTED_PROXIES` | The proxy's address. Only its forwarded headers count. |
| `LH_HTTPS_ONLY` | `1` once the address works. |

Restart with `systemctl restart learnharness-gateway`. Streams need no proxy setting: the gateway sends `X-Accel-Buffering: no`.

## Study folder

Each account connects its own OpenCloud: **Files** in the sidebar, **Connect OpenCloud**, sign in there, choose a folder. The learner can upload, open, download, rename, move, delete and restore in it, and attach from it. The sign-in needs the https address above. Set in `/etc/learnharness/files.env`:

| Setting | Value |
| --- | --- |
| `LH_FILES_URL` | OpenCloud's address |
| `LH_FILES_MOUNT` | Optional: a folder of one OpenCloud user as a read-only mount on this server |
| `LH_FILES_MOUNT_USER`, `LH_FILES_MOUNT_ROOT` | Whose folder that is, and which one in the personal space, such as `Documents/Study` |

And allow the sign-in in OpenCloud, with an `idp.yaml` next to its `opencloud.yaml`. The list replaces OpenCloud's own, so its four clients (`web`, `OpenCloudDesktop`, `OpenCloudAndroid`, `OpenCloudIOS`) must come first, exactly as in `idp/tmp/identifier-registration.yaml` of its data folder. Restart OpenCloud afterwards.

```yaml
clients:
  # … the four existing clients …
  - id: LearnHarness
    name: LearnHarness
    trusted: true
    redirect_uris: ["https://learn.example.org/auth/opencloud/callback"]
```

- The gateway keeps an app token of each connected account, renews it by itself and removes it at OpenCloud when the account disconnects or is deleted. A token opens that user's whole OpenCloud, so no process with an agent in it ever holds one, and it never leaves the chosen folder.
- With the mount, the agent searches and reads the study folder itself, but only for an account that has signed in as that OpenCloud user and only inside its study folder. Everywhere else it gets a copy of each attached file (up to 64 MiB) in the account's uploads.
- The agent has no tool that changes these files, and the mount must be read-only so that nothing else can either.
- Nothing is overwritten: a taken name gets a number. Names a Mac cannot keep apart (case, spelling of umlauts) count as taken. Deleted items go to OpenCloud's trash; emptying it is left to OpenCloud.
- Afterwards: `systemctl restart learnharness-gateway`. It restarts the accounts' instances itself when their settings changed.
- The code is in [`gateway/opencloud.ts`](../gateway/opencloud.ts) and [`src/server/files.ts`](../src/server/files.ts), measured against OpenCloud 9.1.

## New accounts

A `settings.json` and a `themes` folder in `/etc/learnharness/new-account`, copied from the data folder of an account, are what every new account starts with. Afterwards each account changes them for itself.

## Mac

The desktop app of this source tree connects with **Connect to Server…** in the app menu. To build it with your own Apple Development certificate (after `npm ci && npm run plugins:setup`):

```bash
npm run build && node scripts/build-server.mjs
npx electron-builder --mac dir --arm64 -c.mac.type=development -c.mac.notarize=false
```

`dist/mac-arm64/LearnHarness.app` is meant for the Mac that built it. It has no update feed, so an official release never replaces it.

### Further Macs, with updates

For further Macs (Apple silicon), sign with a Developer ID Application certificate and let Apple notarize the app. `LH_NOTARY` is a keychain profile from `xcrun notarytool store-credentials`. The app opens your server at first launch and takes its updates from there:

```bash
scripts/build-connected-mac.sh https://learn.example.org 0.9.301
```

The version must rise with every build. Take the LearnHarness release and add two digits for your own count: 0.9.3 gives 0.9.301, 0.9.302, …

Install the first build by hand from the zip in `dist/connected-VERSION/publish`. For each later one, copy that folder to the server and run `/usr/local/sbin/learnharness-publish-app FOLDER` there. The Macs check at startup and every 24 hours, download, and install when the app quits; **Settings → General** has the button and the switch.

What protects updates:

- The files lie in `/opt/learnharness/app-updates`. Only root can write there, and the gateway hands them only to signed-in devices, over HTTPS (`/auth/app/`).
- macOS (Squirrel.Mac) installs an update only if it carries the same Developer ID signature as the running app, and no lower version. The signing key is on your Mac, never on the server, so a broken-into server cannot install its own program.
- `learnharness-publish-app` compares the checksum again and refuses a version that is not newer.

The build script refuses a zip with a `._` file next to every file. Some Macs leave a few of them inside the unpacked app, and macOS then blocks it with "Apple could not verify" although it is notarized.

## iPhone

Any browser works. The small app in [`ios/`](../ios/README.md) adds file previews, sharing into the study folder and the microphone.

## Data

| Path | Content |
| --- | --- |
| `/var/lib/learnharness/ACCOUNT/data` | Sessions, graph, settings, uploads |
| `/var/lib/learnharness-gateway` | Accounts (scrypt hashes), signed-in devices and the OpenCloud tokens |
| `/var/lib/learnharness-removed` | Deleted accounts, kept for 30 days |
| `/etc/learnharness` | Gateway settings, the Claude token and shared keys |

Back up all four. If the only administrator forgets the password, nobody can reset it in the browser; restore `accounts.json` from a backup.

### Moving in from the desktop app

Close the app and pack the content of its `data` folder (macOS: `~/Library/Application Support/LearnHarness/data`):

```bash
COPYFILE_DISABLE=1 tar -czf learnharness-data.tar.gz -C "$HOME/Library/Application Support/LearnHarness/data" .
```

On the server, `/usr/local/sbin/learnharness-import ACCOUNT_ID learnharness-data.tar.gz`. The app's folder is only read, and the account's earlier data stays beside the new data. Sessions, graph and settings move; provider keys do not. File paths in old sessions keep working where the study folder is mounted at the same path. The two copies do not follow each other: use one of them from then on.

## Build a release

On Linux x64 with Node 26: `npm ci && npm run plugins:setup && npm run build && node scripts/build-server.mjs && scripts/package-linux.sh OUTPUT_DIR`.
