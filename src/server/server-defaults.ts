import * as fs from "node:fs";
import { SETTINGS_FILE } from "../../config.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { CURRENT_SETTINGS_VERSION } from "../core/settings.ts";
import { settingsStore } from "../store/settings.ts";

/** On a server whose owner has stored a Claude token, a new account can learn
 * at once: Claude Code is on and each slot names a model. Only an account that
 * never saved a setting gets this; afterwards every choice is its own. */
export function prepareNewAccount(): void {
	if (!process.env.LH_GATEWAY_SECRET || !process.env.CLAUDE_CODE_OAUTH_TOKEN || fs.existsSync(SETTINGS_FILE)) return;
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
