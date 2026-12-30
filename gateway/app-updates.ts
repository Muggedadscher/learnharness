/**
 * The Mac app's update files, for signed-in devices only (electron/server-updates.cjs).
 * The gateway can read the folder but not write it; root fills it with
 * learnharness-publish-app. The app itself checks who signed what it gets.
 */
import * as fs from "node:fs";
import type * as http from "node:http";
import * as path from "node:path";
import { pipeline } from "node:stream";

/** The whole choice: the list of the newest version, or one packed version. */
const FILE = /^(latest-mac\.yml|LearnHarness-\d{1,6}\.\d{1,6}\.\d{1,6}-arm64-mac\.zip)$/;

/** False when there is no such file. */
export async function answerAppUpdate(directory: string, name: string, request: http.IncomingMessage, response: http.ServerResponse): Promise<boolean> {
	if (!FILE.test(name)) return false;
	let file: fs.promises.FileHandle;
	try { file = await fs.promises.open(path.join(directory, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
	catch { return false; }
	try {
		const stat = await file.stat();
		if (!stat.isFile()) { await file.close(); return false; }
		response.writeHead(200, {
			"Content-Type": "application/octet-stream", "Content-Length": stat.size, "Content-Disposition": "attachment",
			"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Accel-Buffering": "no",
		});
		if (request.method === "HEAD" || stat.size === 0) { await file.close(); response.end(); return true; }
		// Never more than announced; the stream closes the file.
		pipeline(file.createReadStream({ start: 0, end: stat.size - 1 }), response, () => undefined);
		return true;
	} catch (error) {
		await file.close().catch(() => undefined);
		throw error;
	}
}
