import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS, SETTINGS_FILE, THEMES_DIR } from "../../config.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { CURRENT_SETTINGS_VERSION } from "../core/settings.ts";
import { settingsStore } from "../store/settings.ts";

/** A new account on a server can learn at once. It starts with the settings and
 * themes the owner has put into LH_NEW_ACCOUNT_DIR, laid out like a data folder.
 * Without them, but with the owner's Claude token, Claude Code is on and each
 * slot names a model. Only an account that never saved a setting gets this;
 * afterwards every choice is its own. */
export function prepareNewAccount(): void {
	if (!process.env.LH_GATEWAY_SECRET) return;
	// The agent may read this folder (LH_SOURCE_ROOTS). Until the first upload it
	// would tell the learner that an allowed folder is missing.
	fs.mkdirSync(PATHS.uploads, { recursive: true });
	if (fs.existsSync(SETTINGS_FILE)) return;
	const template = process.env.LH_NEW_ACCOUNT_DIR;
	const settings = template && path.join(/* turbopackIgnore: true */ template, path.basename(SETTINGS_FILE));
	if (settings && fs.existsSync(settings)) {
		fs.mkdirSync(PATHS.data, { recursive: true });
		const themes = path.join(/* turbopackIgnore: true */ template, path.basename(THEMES_DIR));
		if (fs.existsSync(themes) && !fs.existsSync(THEMES_DIR)) fs.cpSync(themes, THEMES_DIR, { recursive: true });
		// Last, because an account with settings is no longer new.
		settingsStore.writeSettings(JSON.parse(fs.readFileSync(settings, "utf8")));
		return;
	}
	if (!process.env.CLAUDE_CODE_OAUTH_TOKEN) return;
	settingsStore.writeSettings({
		version: CURRENT_SETTINGS_VERSION,
		claudeCode: { enabled: true },
		models: {
			strong: { model: { provider: CLAUDE_CODE_PROVIDER, id: "opus" } },
			cheap: { model: { provider: CLAUDE_CODE_PROVIDER, id: "haiku" } },
			vision: { model: { provider: CLAUDE_CODE_PROVIDER, id: "sonnet" } },
		},
	});
}
