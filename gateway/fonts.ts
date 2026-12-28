/** The app's three fonts for the pages in front of it. */
import * as fs from "node:fs";
import type * as http from "node:http";
import * as path from "node:path";

const FONTS: Record<string, { type: string; files: string[] }> = {
	// A release carries the title font next to the others (scripts/package-linux.sh).
	title: { type: "font/ttf", files: ["fonts/cmunbx.ttf", "../public/fonts/cmunbx.ttf"] },
	ui: { type: "font/woff2", files: ["fonts/jetbrains-mono.woff2"] },
	prose: { type: "font/woff2", files: ["fonts/source-sans-3.woff2"] },
};
const loaded = new Map<string, Buffer>();

function read(name: string, files: string[]): Buffer | undefined {
	for (const file of loaded.has(name) ? [] : files) {
		try { loaded.set(name, fs.readFileSync(path.join(import.meta.dirname, file))); break; } catch { /* the next place */ }
	}
	return loaded.get(name);
}

export function answerFont(name: string, response: http.ServerResponse): void {
	const font = Object.hasOwn(FONTS, name) ? FONTS[name] : undefined;
	const body = font && read(name, font.files);
	if (!body) { response.writeHead(404, { "Content-Length": 0 }).end(); return; }
	response.writeHead(200, { "Content-Type": font.type, "Content-Length": body.length, "Cache-Control": "public, max-age=604800", "X-Content-Type-Options": "nosniff" }).end(body);
}
