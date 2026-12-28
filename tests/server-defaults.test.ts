import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-server-defaults-"));
process.env.LH_DATA_DIR = directory;
const { SETTINGS_FILE } = await import("../config.ts");
const { prepareNewAccount } = await import("../src/server/server-defaults.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { CLAUDE_CODE_MODEL_ALIASES } = await import("../src/core/contracts/claude-code.ts");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

it("turns Claude Code on for a new server account, once, and only with the owner's token", () => {
	prepareNewAccount();
	process.env.LH_GATEWAY_SECRET = "s";
	prepareNewAccount();
	assert.equal(fs.existsSync(SETTINGS_FILE), false, "neither the desktop app nor a server without a token");
	process.env.CLAUDE_CODE_OAUTH_TOKEN = "t";
	prepareNewAccount();
	const stored = readSettings()!;
	assert.equal(stored.claudeCode?.enabled, true);
	const known = new Set<string>(CLAUDE_CODE_MODEL_ALIASES.map((model) => model.id));
	for (const slot of ["strong", "cheap", "vision"] as const) assert(known.has(stored.models![slot]!.model!.id), slot);
	writeSettings({ ...stored, claudeCode: { enabled: false } });
	prepareNewAccount();
	assert.equal(readSettings()?.claudeCode?.enabled, false, "the account's own choice stays");
	fs.writeFileSync(SETTINGS_FILE, "{");
	prepareNewAccount();
	assert.equal(fs.readFileSync(SETTINGS_FILE, "utf8"), "{", "a damaged file is not replaced");
});
