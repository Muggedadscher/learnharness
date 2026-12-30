// The Mac app for one own server (scripts/build-connected-mac.sh): everything
// from electron-builder.yml, but its updates come from that server.
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { load } = require("js-yaml");
const { updateFeed } = require("./electron/server-updates.cjs");
const { presetServer } = require("./electron/server-connection.cjs");

const { LH_APP_SERVER: server, LH_APP_VERSION: version } = process.env;
const url = updateFeed(presetServer({ learnharnessServer: server }));
if (!url) throw new Error("LH_APP_SERVER must be an https address.");
if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version ?? "")) throw new Error("LH_APP_VERSION must look like 0.9.301.");

const config = load(readFileSync(path.join(__dirname, "electron-builder.yml"), "utf8"));
module.exports = {
	...config,
	// learnharnessRelease: the LearnHarness release this build is based on.
	extraMetadata: { version, learnharnessServer: server, learnharnessRelease: require("./package.json").version },
	publish: { provider: "generic", url },
	mac: {
		...config.mac,
		target: [{ target: "zip", arch: ["arm64"] }],
		// Squirrel.Mac itself refuses a lower version, whatever the server claims.
		extendInfo: { ...config.mac.extendInfo, ElectronSquirrelPreventDowngrades: true },
	},
};
