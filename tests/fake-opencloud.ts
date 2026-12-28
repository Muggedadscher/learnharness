import { createHash } from "node:crypto";
import http from "node:http";

/** The part of OpenCloud 9.1's WebDAV the study folder uses, with its measured
 * answers (405 taken folder, 409 no parent, 412 taken target, uploads that
 * ignore If-None-Match). files.test.ts can run against a real one, too. Its
 * sign-in knows one user and approves at once; `tokens` are the app tokens. */
export function fakeOpenCloud({ user = "learner", tokens = new Set(["token"]), days = 365 }: { user?: string; tokens?: Set<string>; days?: number } = {}) {
	const codes = new Map<string, URLSearchParams>();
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
		const asked = new URL(request.url!, `http://${request.headers.host}`), json = (value: unknown) => end(200, JSON.stringify(value));
		if (asked.pathname === "/.well-known/openid-configuration") return json({ authorization_endpoint: `${asked.origin}/authorize`, token_endpoint: `${asked.origin}/token` });
		if (asked.pathname === "/authorize") {
			const code = `code-${codes.size}`;
			codes.set(code, asked.searchParams);
			return end(302, "", { Location: `${asked.searchParams.get("redirect_uri")}?${new URLSearchParams({ code, state: asked.searchParams.get("state")! })}` });
		}
		if (asked.pathname === "/token") {
			const form = new URLSearchParams(Buffer.concat(chunks).toString()), begun = codes.get(form.get("code") ?? "");
			codes.delete(form.get("code") ?? "");
			const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
			return begun?.get("code_challenge") === proof && begun.get("redirect_uri") === form.get("redirect_uri") && begun.get("client_id") === form.get("client_id") ? json({ access_token: "access" }) : end(400);
		}
		const [scheme, credentials] = (request.headers.authorization ?? "").split(" ");
		const [name, ...token] = scheme === "Basic" ? Buffer.from(credentials ?? "", "base64").toString().split(":") : [];
		if (!(scheme === "Bearer" && credentials === "access") && !(name === user && tokens.has(token.join(":")))) return end(401);
		if (asked.pathname === "/graph/v1.0/me") return json({ onPremisesSamAccountName: user });
		if (asked.pathname === "/auth-app/tokens") {
			if (request.method === "DELETE") return tokens.delete(asked.searchParams.get("token") ?? "") ? end(200) : end(500);
			const created = `app-${asked.searchParams.get("label")}-${tokens.size}-${Date.now()}`;
			tokens.add(created);
			return json({ token: created, expiration_date: new Date(Date.now() + days * 86_400_000).toISOString() });
		}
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
