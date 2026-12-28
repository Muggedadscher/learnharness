import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { fakeOpenCloud } from "./fake-opencloud.ts";
import { numberedName, studyNameProblem, type StudyChange, type StudyFolder, type StudyTrashItem } from "../lib/study-files.ts";
import { filesChangeResponse, filesContentResponse, filesListResponse, filesTrashResponse, filesUploadResponse, parseMultistatus } from "../src/server/files.ts";

/** Set LH_TEST_FILES_URL/_USER/_TOKEN to run the same tests against a real,
 * disposable OpenCloud instead of the stand-in. */
const real = process.env.LH_TEST_FILES_URL;
const server = fakeOpenCloud();
const env: Record<string, string | undefined> = {
	LH_FILES_USER: process.env.LH_TEST_FILES_USER ?? "learner", LH_FILES_TOKEN: process.env.LH_TEST_FILES_TOKEN ?? "token",
	LH_FILES_ROOT: `/Test ${Date.now()} & <Ü>/Studium/`, LH_FILES_MOUNT: "/srv/studium/",
};
const base = "http://localhost/api/files";
const jsonRequest = (body: unknown) => {
	const text = JSON.stringify(body);
	return new Request(base, { method: "POST", body: text, headers: { "Content-Length": String(Buffer.byteLength(text)) } });
};
const query = (values: Record<string, string>) => `?${new URLSearchParams(values)}`;
const json = async <T>(pending: Promise<Response>, status = 200): Promise<T> => {
	const response = await pending, text = await response.text();
	assert.equal(response.status, status, text);
	return JSON.parse(text) as T;
};
const list = (path = "", status = 200) => json<StudyFolder & { error?: string }>(filesListResponse(new Request(base + query({ path })), env), status);
const names = async (path = "") => (await list(path)).entries.map((entry) => entry.name);
const change = (body: StudyChange | Record<string, unknown>, status = 200) => json<{ path: string; error: string }>(filesChangeResponse(jsonRequest(body), env), status);
const upload = (path: string, name: string, content: string, status = 200, headers: Record<string, string> = {}) => json<{ path: string; mount: string; error: string }>(filesUploadResponse(new Request(`${base}/content${query({ path, name })}`, {
	method: "POST", body: content, headers: { "Content-Length": String(Buffer.byteLength(content)), ...headers },
}), env), status);
const open = (path: string, extra: Record<string, string> = {}, headers = {}) => filesContentResponse(new Request(`${base}/content${query({ path, ...extra })}`, { headers }), env);
const trash = async () => (await json<{ items: StudyTrashItem[] }>(filesTrashResponse(new Request(`${base}/trash`), env))).items;

before(async () => {
	if (!real) await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	env.LH_FILES_URL = real ?? `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const root = env.LH_FILES_ROOT!;
	const outer = { ...env, LH_FILES_ROOT: root.split("/")[1] };
	// The study folder's parent can only be made from outside.
	const headers = { Authorization: `Basic ${Buffer.from(`${env.LH_FILES_USER}:${env.LH_FILES_TOKEN}`).toString("base64")}` };
	const drives = await (await fetch(`${env.LH_FILES_URL}/graph/v1.0/me/drives`, { headers })).json() as { value: { id: string; driveType: string }[] };
	const space = drives.value.find((drive) => drive.driveType === "personal")!.id;
	assert.equal((await fetch(`${env.LH_FILES_URL}/dav/spaces/${encodeURIComponent(space)}/${encodeURIComponent(outer.LH_FILES_ROOT!)}`, { method: "MKCOL", headers })).status, 201);
	for (const name of ["Studium", "Private"]) assert.equal((await filesChangeResponse(jsonRequest({ action: "create-folder", path: "", name }), outer)).status, 200);
	const secret = new Request(`${base}/content${query({ path: "Private", name: "secret.txt" })}`, { method: "POST", body: "x", headers: { "Content-Length": "1" } });
	assert.equal((await filesUploadResponse(secret, outer)).status, 200);
	assert.equal((await filesChangeResponse(jsonRequest({ action: "delete", path: "Private/secret.txt" }), outer)).status, 200);
});
after(() => { server.close(); server.closeAllConnections(); });

describe("study folder", () => {
	it("creates, uploads, lists, opens, renames, moves, deletes and restores", async () => {
		await change({ action: "create-folder", path: "", name: "BW & Übung #1 100%" });
		await change({ action: "create-folder", path: "", name: "Ziel" });
		const uploaded = await upload("BW & Übung #1 100%", "Skript 10+1 'a'.txt", "hallo");
		assert.deepEqual(uploaded, { path: "BW & Übung #1 100%/Skript 10+1 'a'.txt", mount: "/srv/studium/BW & Übung #1 100%/Skript 10+1 'a'.txt" });
		const folder = await list("BW & Übung #1 100%");
		assert.equal(folder.mount, "/srv/studium/BW & Übung #1 100%");
		assert.deepEqual(folder.entries.map(({ name, folder, size }) => ({ name, folder, size })), [{ name: "Skript 10+1 'a'.txt", folder: false, size: 5 }]);
		assert.ok(folder.entries[0]!.modified);
		assert.equal(await (await open(uploaded.path)).text(), "hallo");

		const { path } = await change({ action: "rename", path: uploaded.path, name: "Skript.txt" });
		assert.equal((await change({ action: "move", path, to: "Ziel" })).path, "Ziel/Skript.txt");
		assert.deepEqual(await names("Ziel"), ["Skript.txt"]);
		await change({ action: "delete", path: "Ziel/Skript.txt" });
		await change({ action: "delete", path: "Ziel" });
		const [item] = (await trash()).filter((candidate) => candidate.name === "Skript.txt");
		assert.deepEqual([item!.from, item!.folder], ["Ziel", false]);
		// Its folder is gone too and comes back with it.
		assert.equal((await change({ action: "restore", key: item!.key })).path, "Ziel/Skript.txt");
		assert.equal(await (await open("Ziel/Skript.txt")).text(), "hallo");
		await change({ action: "restore", key: item!.key }, 404);
	});

	it("never overwrites: uploads and restored files get a free name, the rest is refused", async () => {
		await change({ action: "create-folder", path: "", name: "Doppelt" });
		assert.equal((await upload("Doppelt", "image.jpg", "one")).path, "Doppelt/image.jpg");
		const both = await Promise.all([upload("Doppelt", "image.jpg", "two"), upload("Doppelt", "image.jpg", "three")]);
		assert.deepEqual(both.map((file) => file.path).sort(), ["Doppelt/image (2).jpg", "Doppelt/image (3).jpg"]);
		assert.equal(await (await open("Doppelt/image.jpg")).text(), "one");
		assert.match((await change({ action: "rename", path: "Doppelt/image.jpg", name: "image (2).jpg" }, 409)).error, /already taken/);
		assert.match((await change({ action: "create-folder", path: "", name: "Doppelt" }, 409)).error, /already taken/);
		await change({ action: "delete", path: "Doppelt/image.jpg" });
		await upload("Doppelt", "image.jpg", "new");
		const [item] = (await trash()).filter((candidate) => candidate.from === "Doppelt");
		assert.equal((await change({ action: "restore", key: item!.key })).path, "Doppelt/image (4).jpg");
		assert.equal(await (await open("Doppelt/image.jpg")).text(), "new");
	});

	it("treats names a Mac cannot keep apart as the same", async () => {
		await change({ action: "create-folder", path: "", name: "Umlaute" });
		await upload("Umlaute", "Übung.pdf", "one");
		assert.equal((await upload("Umlaute", "übung.PDF", "two")).path, "Umlaute/übung (2).PDF");
		await change({ action: "create-folder", path: "", name: "umlaute" }, 409);
		await change({ action: "rename", path: "Umlaute/übung (2).PDF", name: "ÜBUNG.pdf" }, 409);
		assert.equal((await change({ action: "rename", path: "Umlaute/Übung.pdf", name: "übung.pdf" })).path, "Umlaute/übung.pdf", "only its case");
		assert.equal(await (await open("Umlaute/übung.pdf")).text(), "one");
	});

	it("stays inside the study folder", async () => {
		assert.ok(!(await names()).includes("Private"));
		for (const path of ["..", "../Private", "a/../../Private", "/Private", "a//b", "./a", "a\\b", "a\0"]) {
			await list(path, 400);
			assert.equal((await open(path)).status, 400, path);
			await upload(path, "a.txt", "x", 400);
			for (const action of ["rename", "delete", "move"]) await change({ action, path, name: "x", to: "" }, 400);
		}
		for (const name of ["..", "a/b", ".env", " ", "a\nb"]) await change({ action: "create-folder", path: "", name }, 400);
		for (const action of ["rename", "delete", "move"]) await change({ action, path: "", name: "x", to: "Ziel" }, 400);
		// The trash is the whole space's: neighbours stay invisible and untouched.
		assert.ok(!(await trash()).some((item) => item.name === "secret.txt"));
		await change({ action: "restore", key: "../../anything" }, 404);
		await change({ action: "move", path: "Ziel", to: "Ziel" }, 400);
	});

	it("shows only harmless types in the browser and passes ranges through", async () => {
		await upload("", "page.html", "<script>1</script>");
		await upload("", "plain.txt", "0123456789");
		const page = await open("page.html");
		assert.equal(page.headers.get("content-type"), "application/octet-stream");
		assert.match(page.headers.get("content-disposition")!, /^attachment/);
		assert.equal(page.headers.get("x-content-type-options"), "nosniff");
		await page.body?.cancel();
		const part = await open("plain.txt", {}, { range: "bytes=2-4" });
		assert.equal(part.status, 206);
		assert.equal(await part.text(), "234");
		assert.match(part.headers.get("content-disposition")!, /^inline/);
		const saved = await open("plain.txt", { download: "1" });
		assert.match(saved.headers.get("content-disposition")!, /^attachment; filename\*=UTF-8''plain\.txt$/);
		await saved.body?.cancel();
		assert.equal((await open("missing.txt")).status, 404);
	});

	it("an upload that breaks off leaves no file", async () => {
		const controller = new AbortController();
		const body = new ReadableStream({ start(stream) { stream.enqueue(new Uint8Array(1000)); setTimeout(() => { controller.abort(); stream.error(new Error("gone")); }, 200); } });
		const response = await filesUploadResponse(new Request(`${base}/content${query({ path: "", name: "half.bin" })}`, {
			method: "POST", body, duplex: "half", signal: controller.signal, headers: { "Content-Length": "5000" },
		} as RequestInit), env);
		assert.equal(response.status, 400);
		await new Promise((done) => setTimeout(done, 300));
		assert.ok(!(await names()).includes("half.bin"));
	});

	it("applies the request policy on the route that skips the Proxy, and explains a refused token", async () => {
		assert.equal((await filesUploadResponse(new Request(`${base}/content?path=&name=a`, { method: "POST", body: "x", headers: { origin: "http://evil.example" } }), env)).status, 403);
		assert.equal((await filesContentResponse(new Request(`${base}/content?path=plain.txt`), { ...env, LH_GATEWAY_SECRET: "s".repeat(64) })).status, 403);
		assert.equal((await filesContentResponse(new Request("http://evil.example/api/files/content?path=plain.txt"), env)).status, 403);
		const expired = await json<{ error: string }>(filesListResponse(new Request(base), { ...env, LH_FILES_TOKEN: "old" }), 502);
		assert.match(expired.error, /token/);
	});

	it("without settings there is no study folder", async () => {
		assert.deepEqual(await json(filesListResponse(new Request(`${base}?status`), {})), { configured: false });
		assert.deepEqual(await json(filesListResponse(new Request(`${base}?status`), env)), { configured: true });
		await json(filesListResponse(new Request(base), {}), 404);
	});

	it("reads no unbounded body for a change", async () => {
		const large = JSON.stringify({ action: "delete", path: "x".repeat(70_000) });
		await json(filesChangeResponse(new Request(base, { method: "POST", body: large, headers: { "Content-Length": String(large.length) } }), env), 413);
		await json(filesChangeResponse(new Request(base, { method: "POST", body: "{}" }), env), 413);
	});
});

it("numbers taken names before the extension", () => {
	const taken = new Set(["a.pdf", "a (2).pdf", "Ordner"]);
	assert.equal(numberedName("a.pdf", (name) => taken.has(name)), "a (3).pdf");
	assert.equal(numberedName("Ordner", (name) => taken.has(name)), "Ordner (2)");
	assert.equal(numberedName("frei", (name) => taken.has(name)), "frei");
	assert.equal(studyNameProblem("Übung 1.pdf"), null);
});

it("a file the storage still checks is listed as busy, and foreign paths are refused", () => {
	const answer = (href: string, status: string) => `<d:multistatus xmlns:d="DAV:"><d:response><d:href>${href}</d:href><d:propstat><d:prop/><d:status>HTTP/1.1 ${status}</d:status></d:propstat></d:response></d:multistatus>`;
	assert.equal(parseMultistatus(answer("/dav/x/a%20b.pdf", "425 TOO EARLY"), "/dav/x")[0]!.ready, false);
	assert.throws(() => parseMultistatus(answer("/dav/y/a.pdf", "200 OK"), "/dav/x"));
	assert.throws(() => parseMultistatus("<html></html>", "/dav/x"));
});
