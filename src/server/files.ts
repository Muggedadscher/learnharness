/**
 * The study folder: one folder of an OpenCloud space, managed by the learner
 * from the Files page over WebDAV. The agent has no tool for any of this; it
 * reads the same files through a read-only mount (LH_FILES_MOUNT).
 *
 * Nothing here destroys data. Deleting moves to the storage's trash, a new
 * file or folder never takes an existing name, and there is no way to empty
 * the trash. OpenCloud ignores If-None-Match on uploads, so the free name is
 * chosen here.
 *
 * Behind the sign-in gateway, the gateway answers these requests itself
 * (gateway/study-files.ts), so that no process with an agent in it ever holds
 * the token. Without a gateway, the routes under app/api/files do.
 *
 * Settings (environment, all or nothing):
 *   LH_FILES_URL    OpenCloud address
 *   LH_FILES_USER   user name, with LH_FILES_TOKEN, an app token of that user
 *   LH_FILES_ROOT   folder in the user's personal space, "/" for all of it
 *   LH_FILES_MOUNT  optional: the same folder as the agent sees it, or, with
 *                   LH_FILES_MOUNT_ROOT, that folder of the same space
 */
import { DOMParser } from "linkedom";
import {
	joinStudyPath, numberedName, studyName, studyNameProblem, studyParent,
	type StudyChange, type StudyEntry, type StudyFolder, type StudyTrashItem,
} from "../../lib/study-files.ts";
import { uploadFileName } from "./uploads.ts";
import { apiRequestRefusal } from "./desktop-access.ts";

type Env = Record<string, string | undefined>;
interface Settings { origin: string; authorization: string; root: string; mount: (path: string) => string | null }

class FilesError extends Error {
	readonly status: number;
	constructor(status: number, message: string) { super(message); this.status = status; }
}

const METADATA_TIMEOUT_MS = 30_000;
const MAX_CHANGE_BYTES = 64 * 1024;

export function filesConfigured(env: Env = process.env): boolean {
	return Boolean(env.LH_FILES_URL && env.LH_FILES_USER && env.LH_FILES_TOKEN && env.LH_FILES_ROOT);
}

function settings(env: Env): Settings {
	if (!filesConfigured(env)) throw new FilesError(404, "No study folder is connected.");
	return {
		origin: new URL(env.LH_FILES_URL!).origin,
		authorization: `Basic ${Buffer.from(`${env.LH_FILES_USER}:${env.LH_FILES_TOKEN}`).toString("base64")}`,
		root: checkedPath(trimmed(env.LH_FILES_ROOT!)),
		mount: (path) => mountedPath(env, path),
	};
}

const trimmed = (path: string) => path.replace(/^\/+|\/+$/g, "");

/** Where the agent reads `path` of the study folder; null where nothing is
 * mounted. With `above`, a study folder around the mounted one counts too. */
export function mountedPath(env: Env, path: string, { above = false } = {}): string | null {
	const mount = env.LH_FILES_MOUNT?.replace(/\/+$/, "");
	if (!mount) return null;
	const root = trimmed(env.LH_FILES_ROOT ?? "");
	const wanted = joinStudyPath(root, path).split("/").filter(Boolean), mounted = trimmed(env.LH_FILES_MOUNT_ROOT ?? root).split("/").filter(Boolean);
	const same = (count: number) => wanted.slice(0, count).every((part, index) => part.normalize("NFC") === mounted[index]?.normalize("NFC"));
	if (wanted.length >= mounted.length && same(mounted.length)) return [mount, ...wanted.slice(mounted.length)].join("/");
	return above && same(wanted.length) ? mount : null;
}

/** Existing names may be anything the storage allows, but never a way out. */
function checkedPath(value: unknown): string {
	if (typeof value !== "string") throw new FilesError(400, "This path is not valid.");
	if (value === "") return value;
	if (value.split("/").some((part) => !part || part === "." || part === ".." || /[\x00-\x1f\x7f\\]/.test(part))) throw new FilesError(400, "This path is not valid.");
	return value;
}

/** Everything except the study folder itself. */
function itemPath(value: unknown): string {
	const path = checkedPath(value);
	if (!path) throw new FilesError(400, "The study folder itself cannot be changed.");
	return path;
}

function newName(value: unknown): string {
	const name = typeof value === "string" ? value.normalize("NFC").trim() : "";
	const problem = studyNameProblem(name);
	if (problem) throw new FilesError(400, problem);
	return name;
}

const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");

async function send(config: Settings, url: string, init: RequestInit & { duplex?: "half" } = {}): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(config.origin + url, {
			redirect: "error", signal: AbortSignal.timeout(METADATA_TIMEOUT_MS), ...init,
			headers: { ...init.headers as Record<string, string>, Authorization: config.authorization },
		});
	} catch (error) {
		if (init.signal?.aborted) throw error;
		console.error("[files] The storage did not answer:", error);
		throw new FilesError(502, "The study folder's storage does not answer. Please try again.");
	}
	if (response.status === 401) {
		await response.body?.cancel();
		throw new FilesError(502, "OpenCloud refused the app token. Connect OpenCloud again under Settings > Account.");
	}
	return response;
}

/** Turns an unexpected answer into a message. The caller names its own cases. */
async function expect(response: Response, allowed: number[], messages: Record<number, string> = {}): Promise<Response> {
	if (allowed.includes(response.status)) return response;
	const detail = (await response.text().catch(() => "")).slice(0, 500);
	const known: Record<number, [number, string]> = {
		403: [403, "The storage does not allow this."],
		404: [404, "This file or folder no longer exists."],
		423: [409, "This file is open or locked somewhere else. Try again later."],
		425: [409, "The storage is still checking this file. Try again in a moment."],
		507: [507, "The storage is full."],
	};
	if (messages[response.status]) throw new FilesError(409, messages[response.status]!);
	if (known[response.status]) throw new FilesError(...known[response.status]!);
	console.error(`[files] Unexpected answer ${response.status}:`, detail);
	throw new FilesError(502, "The storage reported an error. Please try again.");
}

const spaces = new Map<string, Promise<string>>();

/** The personal space's id does not change, so it is asked for once. */
function spaceId(config: Settings): Promise<string> {
	const key = `${config.origin} ${config.authorization}`;
	let found = spaces.get(key);
	if (!found) {
		found = (async () => {
			const response = await expect(await send(config, "/graph/v1.0/me/drives"), [200]);
			const drives = await response.json() as { value?: { id?: string; driveType?: string }[] };
			const id = drives.value?.find((drive) => drive.driveType === "personal")?.id;
			if (!id) throw new FilesError(502, "The storage has no personal space for this user.");
			return id;
		})();
		spaces.set(key, found);
		found.catch(() => spaces.delete(key));
	}
	return found;
}

async function davPath(config: Settings, path: string): Promise<string> {
	return `/dav/spaces/${encoded(await spaceId(config))}/${encoded(joinStudyPath(config.root, path)).replace(/\/$/, "")}`;
}

interface DavItem { path: string; properties: Map<string, string>; folder: boolean; ready: boolean }

/** One PROPFIND answer. `path` is relative to `base`. */
export function parseMultistatus(xml: string, base: string): DavItem[] {
	const document = new DOMParser().parseFromString(xml, "text/xml");
	type Node = { tagName: string; textContent: string | null; children: Iterable<Node> };
	const local = (node: Node) => node.tagName.slice(node.tagName.indexOf(":") + 1).toLowerCase();
	const named = (node: Node, name: string) => [...node.children].filter((child) => local(child) === name);
	const root = document.documentElement as unknown as Node | null;
	if (!root || local(root) !== "multistatus") throw new FilesError(502, "The storage reported an error. Please try again.");
	return named(root, "response").map((response) => {
		const href = decodeURIComponent(new URL(named(response, "href")[0]?.textContent ?? "", "http://storage").pathname);
		if (href !== base && !href.startsWith(`${base}/`)) throw new FilesError(502, "The storage reported an error. Please try again.");
		const properties = new Map<string, string>();
		let folder = false, ready = false;
		for (const propstat of named(response, "propstat")) {
			if (!/ 200 /.test(`${named(propstat, "status")[0]?.textContent} `)) continue;
			ready = true;
			for (const property of named(propstat, "prop").flatMap((prop) => [...prop.children])) {
				if (local(property) === "resourcetype") folder = named(property, "collection").length > 0;
				else properties.set(local(property), property.textContent ?? "");
			}
		}
		return { path: href.slice(base.length).replace(/^\/|\/$/g, ""), properties, folder, ready };
	});
}

const PROPERTIES = (names: string) => `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><d:resourcetype/>${names}</d:prop></d:propfind>`;

async function propfind(config: Settings, url: string, properties: string): Promise<DavItem[]> {
	const response = await expect(await send(config, url, {
		method: "PROPFIND", headers: { Depth: "1", "Content-Type": "application/xml" }, body: PROPERTIES(properties),
	}), [207]);
	return parseMultistatus(await response.text(), decodeURIComponent(url).replace(/\/$/, ""));
}

const isoDate = (value: string | undefined) => {
	const time = Date.parse(value ?? "");
	return Number.isNaN(time) ? null : new Date(time).toISOString();
};

async function folderItems(config: Settings, path: string, properties: string): Promise<DavItem[]> {
	const items = await propfind(config, await davPath(config, path), properties);
	if (!items.some((item) => item.path === "" && item.folder)) throw new FilesError(400, "This is not a folder.");
	return items.filter((item) => item.path);
}

const folderNames = async (config: Settings, path: string) => (await folderItems(config, path, "")).map((item) => item.path);

async function listFolder(config: Settings, path: string): Promise<StudyEntry[]> {
	// Names with a leading dot are system files (.DS_Store, .space).
	return (await folderItems(config, path, "<d:getlastmodified/><oc:size/>")).filter((item) => !item.path.startsWith(".")).map((item): StudyEntry => ({
		name: item.path, folder: item.folder, size: Number(item.properties.get("size")) || 0,
		modified: isoDate(item.properties.get("getlastmodified")), ...(!item.ready ? { busy: true as const } : {}),
	})).sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

interface TrashEntry { key: string; original: string; item: DavItem }

/** The space's trash also holds files from outside the study folder. They are
 * neither shown nor restorable here. */
async function studyTrash(config: Settings): Promise<TrashEntry[]> {
	const items = await propfind(config, `/dav/spaces/trash-bin/${encoded(await spaceId(config))}/`, "<oc:trashbin-original-location/><oc:trashbin-delete-datetime/><oc:size/><d:getcontentlength/>");
	return items.flatMap((item) => {
		const location = (item.properties.get("trashbin-original-location") ?? "").replace(/^\/+/, "");
		const inside = config.root && `${config.root}/`;
		return item.path && location.startsWith(inside) ? [{ key: item.path, original: location.slice(inside.length), item }] : [];
	});
}

const TAKEN = "This name is already taken in that folder.";
/** Names being uploaded right now, so that two uploads cannot pick the same. */
const uploading = new Set<string>();

/** A Mac shows "Übung.pdf", its decomposed spelling and "übung.pdf" as one
 * name, so its copy of the folder could not hold two of them. */
const sameName = (name: string) => name.normalize("NFC").toLowerCase();

/** The name as it is, or numbered if `folder` already has it. */
async function freeName(config: Settings, folder: string, name: string): Promise<string> {
	const names = new Set((await folderNames(config, folder)).map(sameName));
	return numberedName(name, (candidate) => names.has(sameName(candidate)) || uploading.has(sameName(joinStudyPath(folder, candidate))));
}

/** `from` is the item itself: changing only its case is no conflict. */
async function requireFree(config: Settings, path: string, from?: string): Promise<void> {
	const folder = studyParent(path), wanted = sameName(studyName(path));
	if ((await folderNames(config, folder)).some((name) => sameName(name) === wanted && joinStudyPath(folder, name) !== from)) throw new FilesError(409, TAKEN);
}

async function makeFolder(config: Settings, path: string, existing: "refuse" | "keep"): Promise<void> {
	const response = await send(config, await davPath(config, path), { method: "MKCOL" });
	if (response.status === 405 && existing === "keep") return void await response.body?.cancel();
	await expect(response, [201], { 405: "This name is already taken.", 409: "The folder it belongs to no longer exists." });
}

async function move(config: Settings, from: string, to: string): Promise<void> {
	if (to === from) return;
	if (to.startsWith(`${from}/`)) throw new FilesError(400, "A folder cannot be moved into itself.");
	await requireFree(config, to, from);
	await expect(await send(config, await davPath(config, from), {
		method: "MOVE", headers: { Overwrite: "F", Destination: config.origin + await davPath(config, to) },
	}), [201, 204], { 409: "The target folder no longer exists.", 412: TAKEN });
}

async function restore(config: Settings, key: unknown): Promise<string> {
	const entry = (await studyTrash(config)).find((candidate) => candidate.key === key);
	if (!entry) throw new FilesError(404, "This item is no longer in the trash.");
	const parts = studyParent(entry.original).split("/").filter(Boolean);
	for (let depth = 1; depth <= parts.length; depth++) await makeFolder(config, parts.slice(0, depth).join("/"), "keep");
	const folder = parts.join("/");
	const target = joinStudyPath(folder, await freeName(config, folder, studyName(entry.original)));
	await expect(await send(config, `/dav/spaces/trash-bin/${encoded(await spaceId(config))}/${encoded(key as string)}`, {
		method: "MOVE", headers: { Overwrite: "F", Destination: config.origin + await davPath(config, target) },
	}), [201, 204], { 409: "The former folder could not be created again.", 412: TAKEN });
	return target;
}

async function change(config: Settings, body: Partial<Record<string, unknown>>): Promise<string> {
	switch (body.action as StudyChange["action"]) {
		case "create-folder": {
			const path = joinStudyPath(checkedPath(body.path), newName(body.name));
			await requireFree(config, path);
			await makeFolder(config, path, "refuse");
			return path;
		}
		case "rename": {
			const from = itemPath(body.path);
			const to = joinStudyPath(studyParent(from), newName(body.name));
			await move(config, from, to);
			return to;
		}
		case "move": {
			const from = itemPath(body.path);
			const to = joinStudyPath(checkedPath(body.to), studyName(from));
			await move(config, from, to);
			return to;
		}
		case "delete": {
			const path = itemPath(body.path);
			await expect(await send(config, await davPath(config, path), { method: "DELETE" }), [204]);
			return path;
		}
		case "restore": return restore(config, body.key);
		default: throw new FilesError(400, "Unknown action.");
	}
}

const HEADERS = { "Cache-Control": "no-store" };

async function answer(request: Request, work: () => Promise<Response>): Promise<Response> {
	try {
		return await work();
	} catch (error) {
		if (error instanceof FilesError) return Response.json({ error: error.message }, { status: error.status, headers: HEADERS });
		if (request.signal.aborted) return Response.json({ error: "Cancelled." }, { status: 400, headers: HEADERS });
		console.error("[files] Request failed:", error);
		return Response.json({ error: "Something went wrong. Please try again." }, { status: 500, headers: HEADERS });
	}
}

const requestedPath = (request: Request) => new URL(request.url).searchParams.get("path") ?? "";

/** GET /api/files: one folder. With ?status, only whether there is one. */
export function filesListResponse(request: Request, env: Env = process.env): Promise<Response> {
	return answer(request, async () => {
		if (new URL(request.url).searchParams.has("status")) return Response.json({ configured: filesConfigured(env) }, { headers: HEADERS });
		const config = settings(env), path = checkedPath(requestedPath(request));
		const folder: StudyFolder = { path, entries: await listFolder(config, path), mount: config.mount(path) };
		return Response.json(folder, { headers: HEADERS });
	});
}

/** POST /api/files: one change. */
export function filesChangeResponse(request: Request, env: Env = process.env): Promise<Response> {
	return answer(request, async () => {
		const config = settings(env);
		if (!(Number(request.headers.get("content-length") ?? NaN) <= MAX_CHANGE_BYTES)) throw new FilesError(413, "This request is too large.");
		const body = await request.json().catch(() => null) as Partial<Record<string, unknown>> | null;
		if (!body || typeof body !== "object") throw new FilesError(400, "Unknown action.");
		return Response.json({ path: await change(config, body) }, { headers: HEADERS });
	});
}

export function filesTrashResponse(request: Request, env: Env = process.env): Promise<Response> {
	return answer(request, async () => {
		const items = (await studyTrash(settings(env))).map(({ key, original, item }): StudyTrashItem => {
			const size = item.properties.get("getcontentlength") || item.properties.get("size");
			return { key, name: studyName(original), from: studyParent(original), folder: item.folder, size: size ? Number(size) : null, deleted: isoDate(item.properties.get("trashbin-delete-datetime")) };
		});
		return Response.json({ items: items.sort((a, b) => (b.deleted ?? "").localeCompare(a.deleted ?? "")) }, { headers: HEADERS });
	});
}

/** Types a browser shows without running anything from the file. All others,
 * HTML and SVG above all, are only ever downloaded: they would run as this app. */
const VIEWABLE: Record<string, string> = {
	pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", avif: "image/avif",
	mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav",
	txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8", csv: "text/plain; charset=utf-8",
};

/** /api/files/content skips Next's Proxy, which would truncate an upload, so
 * its handlers apply the request policy themselves before any other work. */
function refused(request: Request, env: Env): Response | undefined {
	const refusal = apiRequestRefusal(request, env);
	if (refusal) return Response.json({ error: refusal }, { status: 403, headers: HEADERS });
}

/** GET /api/files/content: the file itself; ?download saves instead of showing. */
export async function filesContentResponse(request: Request, env: Env = process.env): Promise<Response> {
	const refusal = refused(request, env);
	if (refusal) return refusal;
	return answer(request, async () => {
		const config = settings(env), path = itemPath(requestedPath(request)), name = studyName(path);
		const range = request.headers.get("range");
		const response = await expect(await send(config, await davPath(config, path), {
			signal: request.signal, headers: { "Accept-Encoding": "identity", ...(range ? { Range: range } : {}) },
		}), [200, 206, 416]);
		const type = VIEWABLE[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];
		const inline = type && !new URL(request.url).searchParams.has("download");
		const headers = new Headers({
			...HEADERS, "X-Content-Type-Options": "nosniff",
			"Content-Type": inline ? type : "application/octet-stream",
			"Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
		});
		for (const header of ["content-length", "content-range", "accept-ranges", "last-modified"]) {
			const value = response.headers.get(header);
			if (value) headers.set(header, value);
		}
		return new Response(response.body, { status: response.status, headers });
	});
}

/** POST /api/files/content?path=FOLDER&name=NAME: the raw body becomes a new file. */
export async function filesUploadResponse(request: Request, env: Env = process.env): Promise<Response> {
	const refusal = refused(request, env);
	if (refusal) return refusal;
	return answer(request, async () => {
		const config = settings(env), folder = checkedPath(requestedPath(request));
		const wanted = uploadFileName(new URL(request.url).searchParams.get("name"));
		const length = request.headers.get("content-length");
		if (length === null) throw new FilesError(411, "The size of the file is missing.");
		const path = joinStudyPath(folder, await freeName(config, folder, wanted));
		const reserved = sameName(path);
		if (uploading.has(reserved)) throw new FilesError(409, TAKEN);
		uploading.add(reserved);
		try {
			await expect(await send(config, await davPath(config, path), {
				method: "PUT", duplex: "half", signal: request.signal, headers: { "Content-Type": "application/octet-stream", "Content-Length": length },
				body: length === "0" ? new Uint8Array() : request.body,
			}), [201, 204], { 409: "The folder no longer exists." });
		} finally { uploading.delete(reserved); }
		return Response.json({ path, mount: config.mount(path) }, { headers: HEADERS });
	});
}
