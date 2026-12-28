"use strict";
/**
 * Which server this app shows: its own (default) or a remote LearnHarness
 * server that other devices share. The choice is one origin in
 * connection.json in the device profile; it never moves learning data.
 * Changing it relaunches the app, so every boot has exactly one mode.
 * A build for further Macs can name a server to begin with (`preset`); a choice
 * made on the Mac, also the one for its own server, goes before it.
 */
const fs = require("node:fs");
const path = require("node:path");
const { replaceWithOwnedTemp } = require("./owned-temp-file.cjs");
const { waitForDevServer } = require("./dev-server-readiness.cjs");

const connectionFile = (profile) => path.join(profile, "connection.json");

/** Accepts "host:port" or a full address; only a bare http(s) origin is kept. */
function serverOrigin(input) {
	const text = typeof input === "string" ? input.trim() : "";
	let url;
	try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`); }
	catch { throw new Error("Enter an address such as http://192.168.1.20:3000."); }
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("The address must start with http:// or https://.");
	if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Enter only the server address, without a path or sign-in details.");
	return url.origin;
}

/** The server that this build names (electron-builder extraMetadata), if any. */
function presetServer(metadata) {
	return metadata.learnharnessServer ? serverOrigin(metadata.learnharnessServer) : null;
}

/** Missing or unusable records mean the preset, or else the app's own server. */
function readServer(profile, preset = null) {
	try {
		const { server } = JSON.parse(fs.readFileSync(connectionFile(profile), "utf8"));
		return server === null ? null : serverOrigin(server);
	} catch { return preset; }
}

function saveServer(profile, origin, preset = null) {
	if (origin === null && preset === null) { fs.rmSync(connectionFile(profile), { force: true }); return; }
	const record = `${JSON.stringify({ version: 1, server: origin === null ? null : serverOrigin(origin) })}\n`;
	replaceWithOwnedTemp(connectionFile(profile), (fd) => fs.writeSync(fd, record));
}

/** Exactly the server's own file route; nothing else may open a window. */
function isStudyFile(target, server) {
	try { const url = new URL(target); return url.origin === server && url.pathname === "/api/files/content"; }
	catch { return false; }
}
/** Connecting OpenCloud: the server redirects to OpenCloud's sign-in page. While
 * the window shows it, it may move on there; every other address still leaves
 * the app. No handler of this app answers that page (trustedSender). */
function staysOnSignInPage(current, target, server) {
	try { const { origin, protocol } = new URL(current); return origin !== server && protocol === "https:" && new URL(target).origin === origin; }
	catch { return false; }
}
const STUDY_FILE_WINDOW = {
	width: 1000, height: 800, titleBarStyle: "default",
	webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, plugins: true, preload: undefined, additionalArguments: [] },
};

/** The address form. Resolves true once a new address is saved. */
function askForServer({ BrowserWindow, profile, preset, parent }) {
	return new Promise((resolve) => {
		const win = new BrowserWindow({
			width: 440, height: 220, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
			title: "Connect to Server", show: false, ...(parent ? { parent, modal: true } : {}),
			webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, "connect-preload.cjs") },
		});
		let saved = false;
		// Scoped to this window: the app page can never reach these channels.
		win.webContents.ipc.handle("lh:connection:current", () => readServer(profile, preset) ?? "");
		win.webContents.ipc.handle("lh:connection:save", (_event, input) => {
			try { saveServer(profile, serverOrigin(input)); }
			catch (error) { return error.message; }
			saved = true;
			setImmediate(() => win.close());
			return "";
		});
		win.webContents.ipc.on("lh:connection:cancel", () => win.close());
		win.webContents.on("will-navigate", (event) => event.preventDefault());
		win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		win.once("ready-to-show", () => win.show());
		win.once("closed", () => resolve(saved));
		void win.loadFile(path.join(__dirname, "connect.html"));
	});
}

/** Retry until the server answers. Never falls back to local data on its own.
 * Resolves "ready", "changed" (relaunch) or "quit". */
async function reachServer(url, { dialog, signal, askServer, parent, wait = waitForDevServer, timeoutMs = 8000 }) {
	for (;;) {
		try { await wait(url, { signal, timeoutMs }); return signal?.aborted ? "quit" : "ready"; }
		catch { if (signal?.aborted) return "quit"; }
		const options = {
			type: "warning", message: "Can't reach the LearnHarness server",
			detail: `${url}\n\nCheck that the server is running and that this Mac is connected to its network.`,
			buttons: ["Retry", "Change Server…", "Quit"], defaultId: 0, cancelId: 2,
		};
		const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
		if (signal?.aborted || response === 2) return "quit";
		if (response === 1 && await askServer()) return "changed";
	}
}

module.exports = { isStudyFile, staysOnSignInPage, STUDY_FILE_WINDOW, serverOrigin, presetServer, readServer, saveServer, askForServer, reachServer };
