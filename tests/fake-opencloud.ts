import http from "node:http";

/** The part of OpenCloud 9.1's WebDAV the study folder uses, with its measured
 * answers (405 taken folder, 409 no parent, 412 taken target, uploads that
 * ignore If-None-Match). files.test.ts can run against a real one, too. */
export function fakeOpenCloud() {
	const SPACE = "a$b";
	const files = new Map<string, Buffer | null>([["", null]]);
	const trash = new Map<string, { original: string; tree: [string, Buffer | null][] }>();
	const parent = (path: string) => path.split("/").slice(0, -1).join("/");
	const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
	const entry = (href: string, body: Buffer | null, extra = "") => `<d:response><d:href>${href.split("/").map(encodeURIComponent).join("/").replace(/%24/g, "$")}${body ? "" : "/"}</d:href><d:propstat><d:prop><d:resourcetype>${body ? "" : "<d:collection/>"}</d:resourcetype><d:getlastmodified>Mon, 28 Dec 2026 14:58:32 GMT</d:getlastmodified><oc:size>${body?.length ?? 0}</oc:size>${extra}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat><d:propstat><d:prop><d:getcontentlength></d:getcontentlength></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`;
	const multistatus = (entries: string[]) => `<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${entries.join("")}</d:multistatus>`;
	const take = (path: string) => [...files].filter(([key]) => key === path || key.startsWith(`${path}/`));
	const server = http.createServer(async (request, response) => {
		const chunks: Buffer[] = [];
		try { for await (const chunk of request) chunks.push(chunk as Buffer); } catch { return; }
		const end = (status: number, body: string | Buffer = "", headers = {}) => { response.writeHead(status, headers); response.end(body); };
		if (request.headers.authorization !== `Basic ${Buffer.from("learner:token").toString("base64")}`) return end(401);
		if (request.url === "/graph/v1.0/me/drives") return end(200, JSON.stringify({ value: [{ driveType: "virtual", id: "x" }, { driveType: "personal", id: SPACE }] }));
		const url = decodeURIComponent(request.url!), destination = decodeURIComponent(new URL(String(request.headers.destination ?? "http://x")).pathname);
		const home = `/dav/spaces/${SPACE}/`, bin = `/dav/spaces/trash-bin/${SPACE}/`;
		const to = destination.slice(home.length);
		const place = (tree: [string, Buffer | null][], from: string) => {
			if (files.has(to)) return end(412);
			if (files.get(parent(to)) !== null) return end(409);
			for (const [key, body] of tree) files.set(to + key.slice(from.length), body);
			end(201);
			return true;
		};
		if (url.startsWith(bin)) {
			const key = url.slice(bin.length), item = trash.get(key);
			if (request.method === "PROPFIND") return end(207, multistatus([entry(bin.slice(0, -1), null), ...[...trash].map(([id, { original, tree }]) => entry(bin + id, tree[0]![1], `<oc:trashbin-original-location>${xml(original)}</oc:trashbin-original-location><oc:trashbin-delete-datetime>Mon, 28 Dec 2026 14:58:32 +0000</oc:trashbin-delete-datetime>`))]));
			if (!item) return end(404);
			if (place(item.tree, item.original)) trash.delete(key);
			return;
		}
		const path = url.slice(home.length).replace(/\/$/, "");
		if (request.method === "MKCOL") return files.has(path) ? end(405) : files.get(parent(path)) !== null ? end(409) : (files.set(path, null), end(201));
		if (request.method === "PUT") return files.get(parent(path)) !== null ? end(409) : (files.set(path, Buffer.concat(chunks)), end(201));
		if (!files.has(path)) return end(404);
		const body = files.get(path)!;
		if (request.method === "PROPFIND") return end(207, multistatus([entry(home + path, body), ...(request.headers.depth === "1" ? [...files].filter(([key]) => key && key !== path && parent(key) === path).map(([key, value]) => entry(home + key, value)) : [])]));
		if (request.method === "MOVE") { const tree = take(path); if (place(tree, path)) for (const [key] of tree) files.delete(key); return; }
		if (request.method === "DELETE") { const tree = take(path); trash.set(`id-${trash.size}-${tree.length}`, { original: path, tree }); for (const [key] of tree) files.delete(key); return end(204); }
		const range = /bytes=(\d+)-(\d+)/.exec(request.headers.range ?? "");
		if (range) return end(206, body.subarray(Number(range[1]), Number(range[2]) + 1), { "Content-Range": `bytes ${range[1]}-${range[2]}/${body.length}` });
		end(200, body, { "Content-Length": body.length, "Content-Type": "text/html" });
	});
	return server;
}
