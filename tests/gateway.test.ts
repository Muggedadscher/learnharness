/** The sign-in gateway over real sockets, with small stand-ins for each account's LearnHarness. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fakeOpenCloud } from "./fake-opencloud.ts";
import type { Instances } from "../gateway/instances.ts";
import { clientAddress, LoginLimiter } from "../gateway/rate-limit.ts";
import { OpenCloudConnections } from "../gateway/opencloud.ts";
import { createGateway, safeNext, type GatewayOptions } from "../gateway/server.ts";
import { Store, type Account } from "../gateway/store.ts";

const PASSWORD = "richtig-langes-passwort";
interface Answer { status: number; headers: http.IncomingHttpHeaders; body: string; cookie?: string }

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const listen = async (server: http.Server, port = 0) => {
	await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
	cleanups.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
	return (server.address() as AddressInfo).port;
};

/** One fake LearnHarness: it says whose it is and what it received. */
async function backend(account: Account) {
	const server = http.createServer((request, response) => {
		if (request.url === "/api/events") {
			response.writeHead(200, { "Content-Type": "text/event-stream" });
			response.write(": open\n\n");
			return;
		}
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => {
			response.writeHead(200, { "Content-Type": "application/json", Connection: "x-private", "x-private": "1" });
			response.end(JSON.stringify({ owner: account.name, url: request.url, headers: request.headers, bytes: Buffer.concat(chunks).length }));
		});
	});
	await listen(server, account.port);
	return server;
}

function setup(options: Partial<GatewayOptions> = {}) {
	const directory = fs.mkdtempSync(path.join(tmpdir(), "lh-gateway-"));
	cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }));
	const calls: string[] = [];
	const instances: Instances = {
		start: async (account) => { calls.push(`start ${account.name}`); },
		stop: async (account) => { calls.push(`stop ${account.name}`); },
		remove: async (account) => { calls.push(`remove ${account.name}`); },
	};
	const store = new Store(directory);
	return { directory, calls, store, server: createGateway({ store, instances, log: () => {}, ...options }) };
}

describe("sign-in gateway", () => {
	let port: number, store: Store, calls: string[], directory: string;
	const call = (url: string, { method = "GET", headers = {}, form, body, cookie }: { method?: string; headers?: http.OutgoingHttpHeaders; form?: Record<string, string>; body?: Buffer; cookie?: string } = {}) =>
		new Promise<Answer>((resolve, reject) => {
			const payload = form ? Buffer.from(new URLSearchParams(form).toString()) : body;
			const request = http.request({ host: "127.0.0.1", port, path: url, method, agent: false, headers: {
				...(form ? { "Content-Type": "application/x-www-form-urlencoded", Origin: `http://127.0.0.1:${port}` } : {}),
				...(payload ? { "Content-Length": payload.length } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers,
			} }, (response) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk)).on("error", reject).on("end", () => resolve({
					status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks).toString(), cookie: response.headers["set-cookie"]?.[0]?.split(";")[0],
				}));
			});
			request.on("error", reject).end(payload);
		});
	const login = (name: string, extra: Parameters<typeof call>[1] = {}, password = PASSWORD) => call("/auth/login", { method: "POST", form: { name, password, ...extra.form }, cookie: extra.cookie, headers: extra.headers });
	const post = (url: string, cookie: string | undefined, form: Record<string, string> = {}) => call(url, { method: "POST", cookie, form });
	const page = { Accept: "text/html" };

	async function boot(options: Partial<GatewayOptions> = {}) {
		const made = setup(options);
		({ store, calls, directory } = made);
		port = await listen(made.server);
	}
	beforeEach(() => boot());

	it("sets up exactly one first account, then closes setup", async () => {
		assert.equal((await call("/auth/login")).headers.location, "/auth/setup");
		assert.equal((await post("/auth/setup", undefined, { name: "Anna", password: "kurz" })).status, 400);
		const [one, two] = await Promise.all(["Anna", "Ben"].map((name) => post("/auth/setup", undefined, { name, password: PASSWORD })));
		assert.deepEqual([one!.status, two!.status].sort(), [303, 400], "two setups at once leave one account");
		assert.equal(store.list().length, 1);
		assert.equal(store.list()[0]!.admin, true);
		assert.equal((await post("/auth/setup", undefined, { name: "Eve", password: PASSWORD })).headers.location, "/auth/login");
		assert.equal(store.list().length, 1);
		assert.equal(calls.length, 1);
	});

	it("refuses a damaged account file instead of reopening setup", () => {
		fs.writeFileSync(path.join(directory, "accounts.json"), "{");
		assert.throws(() => new Store(directory));
		fs.writeFileSync(path.join(directory, "accounts.json"), "{}");
		assert.throws(() => new Store(directory));
	});

	it("keeps no password or cookie in its files, and files private", async () => {
		await store.create("Anna", PASSWORD, { first: true });
		const cookie = (await login("anna")).cookie!;
		for (const name of ["accounts.json", "sessions.json"]) {
			const file = path.join(directory, name), text = fs.readFileSync(file, "utf8");
			assert(!text.includes(PASSWORD) && !text.includes(cookie.split("=")[1]!), name);
			assert.equal(fs.statSync(file).mode & 0o777, 0o600);
		}
		assert(new Store(directory).session(cookie.split("=")[1]!), "a restart keeps people signed in");
	});

	it("lets nothing through without a sign-in", async () => {
		const anna = await store.create("Anna", PASSWORD, { first: true });
		await backend(anna);
		for (const url of ["/api/chats", "/chat/chat_1", "/manifest.webmanifest", "/_next/static/x.js", "//api/chats"]) {
			const answer = await call(url, { headers: { "x-learnharness-gateway": anna.secret } });
			assert.equal(answer.status, 401, url);
			assert(!answer.body.includes("owner"));
		}
		const redirect = await call("/chat/chat_1?prompt=a", { headers: page });
		assert.equal(redirect.status, 303);
		assert.equal(redirect.headers.location, "/auth/login?next=%2Fchat%2Fchat_1%3Fprompt%3Da");
		assert.equal((await call("/api/chats", { cookie: "lh_session=falsch" })).status, 401);
		assert.equal((await call("/apple-icon.png")).status, 200, "the Home Screen icon needs no sign-in");
		assert.equal((await call("/auth/health")).status, 200);
	});

	it("sends each account only to its own LearnHarness and strips what the client claims", async () => {
		const anna = await store.create("Anna", PASSWORD, { first: true }), ben = await store.create("Ben", PASSWORD);
		await backend(anna); await backend(ben);
		assert.notEqual(anna.port, ben.port);
		for (const account of [anna, ben]) {
			const cookie = (await login(account.name)).cookie!;
			const answer = await call("/api/uploads?name=a.pdf", { method: "POST", body: Buffer.alloc(300_000, 1), cookie: `${cookie}; other=1`, headers: {
				"x-learnharness-gateway": "gefälscht".normalize("NFKD").replace(/[^\x20-\x7e]/g, ""), "x-forwarded-proto": "https", "x-forwarded-for": "8.8.8.8",
			} });
			const seen = JSON.parse(answer.body) as { owner: string; url: string; bytes: number; headers: Record<string, string> };
			assert.equal(seen.owner, account.name);
			assert.equal(seen.url, "/api/uploads?name=a.pdf");
			assert.equal(seen.bytes, 300_000);
			assert.equal(seen.headers["x-learnharness-gateway"], account.secret);
			assert.equal(seen.headers.cookie, "other=1", "the session cookie stays in the gateway");
			assert.equal(seen.headers["x-forwarded-proto"], "http");
			assert.equal(seen.headers["x-forwarded-for"], "127.0.0.1");
			assert.equal(seen.headers.host, `127.0.0.1:${port}`);
			assert.equal(answer.headers["x-private"], undefined);
			assert.equal(answer.headers["x-accel-buffering"], "no");
		}
	});

	it("rejects wrong sign-ins alike, and too many of them", async () => {
		await store.create("Anna", PASSWORD, { first: true });
		const wrong = await login("Anna", {}, "falsches-passwort"), unknown = await login("Niemand", {}, "falsches-passwort");
		assert.equal(wrong.status, 401);
		assert.equal(wrong.body.replace("Anna", ""), unknown.body.replace("Niemand", ""));
		const rest = await Promise.all(Array.from({ length: 12 }, () => login("Anna", {}, "falsches-passwort")));
		assert.equal(rest.filter((answer) => answer.status === 401).length, 8, "parallel guesses share the same ten");
		const blocked = await login("Anna");
		assert.equal(blocked.status, 429);
		assert(Number(blocked.headers["retry-after"]) > 800);
	});

	it("refuses forms from other sites", async () => {
		await store.create("Anna", PASSWORD, { first: true });
		for (const headers of [{ Origin: "https://evil.example" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }]) {
			assert.equal((await login("Anna", { headers })).status, 403, JSON.stringify(headers));
		}
		const cookie = (await login("Anna")).cookie;
		const answer = await call("/auth/logout-all", { method: "POST", cookie, body: Buffer.from(""), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
		assert.equal(answer.status, 403, "no origin at all");
	});

	it("switches among accounts proved on this device, and only those", async () => {
		const anna = await store.create("Anna", PASSWORD, { first: true }), ben = await store.create("Ben", PASSWORD), eve = await store.create("Eve", PASSWORD);
		const first = (await login("Anna")).cookie!;
		assert.equal((await post("/auth/switch", first, { account: ben.id })).status, 400);
		const both = (await login("Ben", { cookie: first, form: { add: "1" } })).cookie!;
		assert.notEqual(both, first);
		assert.equal((await call("/auth/me", { cookie: first })).status, 401, "the old cookie ends");
		assert.equal(JSON.parse((await call("/auth/me", { cookie: both })).body).id, ben.id);
		assert.deepEqual(JSON.parse((await post("/auth/switch", both, { account: anna.id })).body), { next: "/" });
		assert.equal(JSON.parse((await call("/auth/me", { cookie: both })).body).id, anna.id);
		assert.equal((await post("/auth/switch", both, { account: eve.id })).status, 400);
	});

	it("ends open streams on switch, sign-out, lock and password change", async () => {
		const anna = await store.create("Anna", PASSWORD, { first: true }), ben = await store.create("Ben", PASSWORD);
		await backend(anna); await backend(ben);
		const stream = (cookie: string) => new Promise<{ ended: Promise<void> }>((resolve, reject) => {
			http.get({ host: "127.0.0.1", port, path: "/api/events", agent: false, headers: { Cookie: cookie } }, (response) => {
				const ended = new Promise<void>((done) => { response.on("close", done); response.on("error", () => {}); });
				response.once("data", () => resolve({ ended }));
			}).on("error", reject);
		});
		const admin = (await login("Anna")).cookie!;
		const benCookie = (await login("Ben")).cookie!;
		let open = await stream(benCookie);
		await post("/auth/accounts/lock", admin, { account: ben.id });
		await open.ended;
		assert.equal((await call("/api/chats", { cookie: benCookie })).status, 401);
		assert.equal((await login("Ben")).status, 401, "a locked account cannot sign in");
		await post("/auth/accounts/unlock", admin, { account: ben.id });
		const again = (await login("Ben")).cookie!;
		open = await stream(again);
		const other = await stream(admin);
		await post("/auth/logout", again);
		await open.ended;
		const second = (await login("Anna")).cookie!;
		assert.equal((await post("/auth/password", second, { current: PASSWORD, password: "ein-ganz-neues" })).status, 200);
		await other.ended;
		assert.equal((await call("/api/chats", { cookie: admin })).status, 401);
		assert.equal((await call("/api/chats", { cookie: second })).status, 200, "this device stays signed in");
	});

	it("manages accounts only as admin, with the own password for lasting steps", async () => {
		const anna = await store.create("Anna", PASSWORD, { first: true }), ben = await store.create("Ben", PASSWORD);
		const user = (await login("Ben")).cookie, admin = (await login("Anna")).cookie;
		for (const [url, form] of [["/auth/accounts", { name: "Eve", password: PASSWORD }], ["/auth/accounts/lock", { account: anna.id }], ["/auth/accounts/delete", { account: anna.id, current: PASSWORD }], ["/auth/accounts/reset", { account: anna.id, current: PASSWORD, password: PASSWORD }]] as const) {
			assert.equal((await post(url, user, form)).status, 403, url);
		}
		const overview = async (cookie: string | undefined) => JSON.parse((await call("/auth/account", { cookie })).body);
		assert.deepEqual([(await overview(user)).admin, (await overview(user)).accounts], [false, []], "others stay unseen");
		assert.deepEqual((await overview(admin)).accounts, [{ id: ben.id, name: "Ben", locked: false }]);
		assert.equal((await post("/auth/accounts", admin, { name: " ANNA ", password: PASSWORD })).status, 400, "names are unique");
		assert.equal((await post("/auth/accounts/lock", admin, { account: anna.id })).status, 400, "never lock yourself out");
		assert.equal((await post("/auth/accounts/delete", admin, { account: ben.id, current: "falsches-passwort" })).status, 400);
		assert(store.get(ben.id));
		assert.equal((await post("/auth/accounts/delete", admin, { account: ben.id, current: PASSWORD })).status, 200);
		assert.equal(store.get(ben.id), undefined);
		assert.deepEqual(calls, ["remove Ben"]);
		assert.equal((await call("/auth/me", { cookie: user })).status, 401);
	});

	it("keeps an account whose data could not be set aside, locked for a retry", async () => {
		await boot({ instances: { start: async () => {}, stop: async () => {}, remove: async () => { throw new Error("busy"); } } });
		await store.create("Anna", PASSWORD, { first: true });
		const ben = await store.create("Ben", PASSWORD), admin = (await login("Anna")).cookie;
		assert.equal((await post("/auth/accounts/delete", admin, { account: ben.id, current: PASSWORD })).status, 400);
		assert.equal(store.get(ben.id)?.locked, true);
	});

	it("escapes names and never redirects to another site", async () => {
		const wrong = await login("<script>\"'&", {}, "falsches-passwort");
		assert(!wrong.body.includes("<script>"));
		for (const bad of [null, "", "//evil.example", "/\\evil.example", "https://evil.example", "/auth/logout", "/\t/evil.example", "javascript:alert(1)"]) assert.equal(safeNext(bad), "/", String(bad));
		assert.equal(safeNext("/chat/chat_1?x=1"), "/chat/chat_1?x=1");
	});

	it("takes only colours from the look cookie, and brings its own fonts", async () => {
		await store.create("Anna", PASSWORD, { first: true });
		const light = "light.ffffff.111111.f5f5f5.777777.dddddd.cc0000";
		assert((await call("/auth/login", { cookie: `lh_look=${light}` })).body.includes(":root{color-scheme:light;--background:#ffffff;"));
		for (const bad of ["light.ffffff", "</style><script>", `${light}}body{}`]) assert((await call("/auth/login", { cookie: `lh_look=${bad}` })).body.includes(":root{color-scheme:dark;--background:#141414;"), bad);
		for (const name of ["title", "ui", "prose"]) assert.equal((await call(`/auth/fonts/${name}`)).status, 200, name);
		for (const name of ["nope", "../store.ts", "%2e%2e%2fstore.ts", "constructor"]) assert.notEqual((await call(`/auth/fonts/${name}`)).status, 200, name);
	});

	it("signs out by form with a redirect, from the app with the next address", async () => {
		await store.create("Anna", PASSWORD, { first: true });
		const form = await call("/auth/logout", { method: "POST", cookie: (await login("Anna")).cookie, form: {}, headers: page });
		assert.deepEqual([form.status, form.headers.location], [303, "/auth/login"]);
		const app = await post("/auth/logout", (await login("Anna")).cookie);
		assert.deepEqual([app.status, JSON.parse(app.body)], [200, { next: "/auth/login" }]);
		assert.match(app.headers["set-cookie"]![0]!, /Max-Age=0/);
	});

	it("shows a starting page and starts a stopped instance once", async () => {
		await store.create("Anna", PASSWORD, { first: true });
		const cookie = (await login("Anna")).cookie;
		const answers = await Promise.all([call("/", { cookie, headers: page }), call("/api/chats", { cookie })]);
		assert.deepEqual(answers.map((answer) => answer.status), [503, 503]);
		assert(answers[0]!.body.includes("Starting LearnHarness") && answers[0]!.body.includes("/auth/logout"), "a way out without a running instance");
		assert.equal(JSON.parse(answers[1]!.body).error.includes("starting"), true);
		assert.deepEqual(calls, ["start Anna"]);
	});

	it("behind a trusted HTTPS proxy: secure cookie, real address, and no plain HTTP if so configured", async () => {
		await boot({ trustedProxies: new Set(["127.0.0.1"]), httpsOnly: true });
		const anna = await store.create("Anna", PASSWORD, { first: true });
		await backend(anna);
		assert.equal((await login("Anna")).status, 403);
		const headers = { "X-Forwarded-Proto": "https", "X-Forwarded-For": "1.1.1.1, 203.0.113.7" };
		const answer = await login("Anna", { headers });
		assert.match(answer.headers["set-cookie"]![0]!, /^__Host-lh_session=\S+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
		const seen = JSON.parse((await call("/api/chats", { cookie: answer.cookie, headers })).body) as { headers: Record<string, string> };
		assert.equal(seen.headers["x-forwarded-proto"], "https");
		assert.equal(seen.headers["x-forwarded-for"], "203.0.113.7");
		assert.equal((await call("/api/chats", { cookie: answer.cookie!.replace("__Host-", ""), headers })).status, 401);
	});

	it("hands the Mac app's updates only to signed-in devices, and only those files", async () => {
		const appUpdates = fs.mkdtempSync(path.join(tmpdir(), "lh-updates-"));
		cleanups.push(() => fs.rmSync(appUpdates, { recursive: true, force: true }));
		const zip = "LearnHarness-0.9.301-arm64-mac.zip", content = Buffer.alloc(300_000, 7);
		fs.writeFileSync(path.join(appUpdates, zip), content);
		fs.writeFileSync(path.join(appUpdates, "latest-mac.yml"), "version: 0.9.301\n");
		fs.writeFileSync(path.join(appUpdates, "secret.txt"), "private");
		fs.symlinkSync(path.join(appUpdates, "secret.txt"), path.join(appUpdates, "LearnHarness-0.9.302-arm64-mac.zip"));
		fs.mkdirSync(path.join(appUpdates, "LearnHarness-0.9.303-arm64-mac.zip"));
		await boot({ appUpdates });
		const anna = await store.create("Anna", PASSWORD, { first: true });
		await backend(anna);
		for (const file of [zip, "latest-mac.yml", "secret.txt"]) {
			const answer = await call(`/auth/app/${file}`);
			assert.equal(answer.status, 401, file);
			assert.deepEqual(JSON.parse(answer.body), { error: "Please sign in again." }, "the same answer whether or not the file exists");
		}
		const cookie = (await login("Anna")).cookie!;
		assert.equal((await call("/auth/app/latest-mac.yml?noCache=1abc", { cookie })).body, "version: 0.9.301\n");
		const download = await call(`/auth/app/${zip}`, { cookie });
		assert.deepEqual([download.status, download.headers["content-length"], download.headers["cache-control"], download.headers["content-disposition"]], [200, "300000", "private, no-store", "attachment"]);
		assert(Buffer.from(download.body).equals(content));
		const head = await call(`/auth/app/${zip}`, { method: "HEAD", cookie });
		assert.deepEqual([head.status, head.headers["content-length"], head.body], [200, "300000", ""]);
		for (const bad of ["", ".", "secret.txt", "../secret.txt", "..%2Fsecret.txt", "%2e%2e/accounts.json", `x/${zip}`, `${zip}.bak`, `${zip}%00`, "latest.yml", "LearnHarness-0.9.302-arm64-mac.zip", "LearnHarness-0.9.303-arm64-mac.zip", "LearnHarness-0.9.304-arm64-mac.zip"]) {
			const answer = await call(`/auth/app/${bad}`, { cookie });
			assert.equal(answer.status, 404, bad);
			assert(!answer.body.includes("private"), bad);
		}
		for (const method of ["POST", "PUT", "DELETE"]) assert.notEqual((await call(`/auth/app/${zip}`, { method, cookie, headers: { Origin: `http://127.0.0.1:${port}` } })).status, 200, method);
		assert(fs.readFileSync(path.join(appUpdates, zip)).equals(content));
		await post("/auth/logout", cookie);
		assert.equal((await call(`/auth/app/${zip}`, { cookie })).status, 401);
	});

	it("offers setup only to the home network", async () => {
		await boot({ trustedProxies: new Set(["127.0.0.1"]) });
		assert.equal((await call("/auth/setup", { headers: { "X-Forwarded-For": "203.0.113.7" } })).status, 403);
		assert.equal((await call("/auth/setup", { headers: { "X-Forwarded-For": "10.1.2.3" } })).status, 200);
		await boot();
		assert.equal((await call("/auth/setup", { headers: { "X-Forwarded-For": "10.1.2.3" } })).status, 403, "through a proxy that is not declared");
	});

	describe("each account's own OpenCloud", () => {
		const headers = { "X-Forwarded-Proto": "https", Origin: "", "Sec-Fetch-Site": "same-origin" };
		const MOUNT = { LH_FILES_MOUNT: "/srv/study", LH_FILES_MOUNT_USER: "learner", LH_FILES_MOUNT_ROOT: "Docs/Study" };
		let cloud: string, tokens: Set<string>, openCloud: OpenCloudConnections;
		const secure = (url: string, options: Parameters<typeof call>[1] = {}) => call(url, { ...options, headers: { ...headers, Origin: `https://127.0.0.1:${port}`, ...options.headers } });
		const signInTo = async (name: string) => (await login(name, { headers: { ...headers, Origin: `https://127.0.0.1:${port}` } })).cookie!;
		async function start(settings: Record<string, string> = {}, options: Parameters<typeof fakeOpenCloud>[0] = {}) {
			tokens = new Set(["token"]);
			cloud = `http://127.0.0.1:${await listen(fakeOpenCloud({ tokens, ...options }))}`;
			const state = fs.mkdtempSync(path.join(tmpdir(), "lh-opencloud-"));
			cleanups.push(() => fs.rmSync(state, { recursive: true, force: true }));
			openCloud = new OpenCloudConnections(state, { LH_FILES_URL: cloud, ...settings }, () => {});
			await boot({ trustedProxies: new Set(["127.0.0.1"]), openCloud });
			for (const folder of ["Docs", "Docs/Study", "Docs/Study/BW", "Private"]) assert.equal((await fetch(`${cloud}/dav/spaces/a$b/${folder}`, { method: "MKCOL", headers: { Authorization: `Basic ${Buffer.from("learner:token").toString("base64")}` } })).status, 201);
			return path.join(state, "opencloud.json");
		}
		const begin = async (cookie: string) => JSON.parse((await secure("/auth/opencloud/connect", { method: "POST", form: {}, cookie })).body).next as string;
		/** What the browser does: our redirect, OpenCloud's sign-in, and back. */
		const visit = async (next: string, cookie: string) => {
			const there = (await secure(next, { cookie })).headers.location!;
			return new URL((await fetch(there, { redirect: "manual" })).headers.get("location")!);
		};
		const connect = async (cookie: string) => { const back = await visit(await begin(cookie), cookie); return await secure(back.pathname + back.search, { cookie }); };
		const status = async (cookie: string) => JSON.parse((await secure("/api/files?status", { cookie })).body);
		const choose = (cookie: string, folder: string) => secure("/auth/opencloud/folder", { method: "POST", form: { path: folder }, cookie });

		it("connects by signing in there, keeps the token to itself, and keeps accounts apart", async () => {
			const file = await start(MOUNT);
			const anna = await store.create("Anna", PASSWORD, { first: true }), ben = await store.create("Ben", PASSWORD);
			await backend(anna); await backend(ben);
			const a = await signInTo("Anna"), b = await signInTo("Ben");
			assert.deepEqual(await status(a), { configured: false, openCloud: { user: null, folder: null } });
			const connected = await connect(a);
			assert.deepEqual([connected.status, connected.headers.location], [303, "/files"]);
			assert.deepEqual(await status(a), { configured: false, openCloud: { user: "learner", folder: null } });
			assert.equal(JSON.parse((await secure("/api/files", { cookie: a })).body).owner, "Anna", "nothing to show before a folder is chosen");
			const names = async (url: string) => JSON.parse((await secure(url, { cookie: a })).body).entries.map((entry: { name: string }) => entry.name);
			assert.deepEqual(await names("/api/files?whole=1"), ["Docs", "Private"]);
			const stream = (cookie: string) => new Promise<http.IncomingMessage>((resolve, reject) => {
				http.get({ host: "127.0.0.1", port, path: "/api/events", agent: false, headers: { ...headers, Cookie: cookie } }, (response) => { response.on("error", () => {}).resume(); resolve(response); }).on("error", reject);
			});
			const [annas, bens] = [await stream(a), await stream(b)], closed = new Promise((resolve) => annas.once("close", resolve));
			calls.length = 0;
			assert.equal((await choose(a, "Nowhere")).status, 400);
			assert.equal((await choose(a, "../x")).status, 400);
			assert.deepEqual(JSON.parse((await choose(a, "Docs/Study")).body).openCloud, { user: "learner", folder: "Docs/Study" });
			assert.deepEqual(calls, ["start Anna"], "the agent's folder reaches the instance");
			await closed;
			assert.equal(bens.destroyed, false, "only the restarted account's pages are cut off");
			assert.deepEqual([openCloud.mount(anna.id), openCloud.mount(ben.id)], ["/srv/study", undefined]);
			assert.deepEqual(await names("/api/files"), ["BW"]);

			assert.deepEqual(await status(b), { configured: false, openCloud: { user: null, folder: null } });
			assert.equal(JSON.parse((await secure("/api/files?path=BW", { cookie: b })).body).owner, "Ben");
			const stored = JSON.parse(fs.readFileSync(file, "utf8")).connections[anna.id] as { token: string };
			assert(tokens.has(stored.token));
			assert.equal(fs.statSync(file).mode & 0o777, 0o600);
			for (const url of ["/api/chats", "/auth/account", "/api/files?status"]) assert(!(await secure(url, { cookie: a })).body.includes(stored.token), url);

			assert.equal((await secure("/auth/opencloud/disconnect", { method: "POST", form: {}, cookie: a })).status, 200);
			assert.deepEqual([...tokens], ["token"], "its token is gone at OpenCloud, too");
			assert.equal(openCloud.mount(anna.id), undefined);
		});

		it("finishes a sign-in only in the browser, for the account and as often as it began", async () => {
			await start();
			const anna = await store.create("Anna", PASSWORD, { first: true }); await store.create("Ben", PASSWORD);
			const a = await signInTo("Anna"), other = await signInTo("Anna"), b = await signInTo("Ben");
			const next = await begin(a), back = await visit(next, a);
			for (const cookie of [other, b]) {
				assert.equal((await secure(next, { cookie })).status, 400);
				assert.equal((await secure(back.pathname + back.search, { cookie })).status, 400);
			}
			assert.equal(openCloud.state(anna.id)!.user, null);
			assert.equal((await secure(back.pathname + back.search, { cookie: a })).status, 303);
			assert.equal((await secure(back.pathname + back.search, { cookie: a })).status, 400);
			assert.equal((await secure(`/auth/opencloud/callback?${new URLSearchParams({ state: new URLSearchParams(next.split("?")[1]).get("state")!, error: "access_denied" })}`, { cookie: a })).status, 400);
			const plain = await call("/auth/opencloud/connect", { method: "POST", form: {}, cookie: (await login("Anna")).cookie });
			assert.match(JSON.parse(plain.body).error, /https address/);
			assert.equal((await call("/auth/opencloud/connect", { method: "POST", form: {}, cookie: a, headers: { ...headers, Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" } })).status, 403);
		});

		it("mounts only what the study folder and the mounted folder have in common", async () => {
			await start(MOUNT);
			const anna = await store.create("Anna", PASSWORD, { first: true });
			const cookie = await signInTo("Anna");
			await connect(cookie);
			for (const [folder, mount, inside] of [["Docs/Study", "/srv/study", "/srv/study/BW"], ["Docs/Study/BW", "/srv/study/BW", null], ["Docs", "/srv/study", null], ["", "/srv/study", null], ["Private", undefined, null]] as const) {
				await choose(cookie, folder);
				assert.equal(openCloud.mount(anna.id), mount, folder);
				if (inside) assert.equal(JSON.parse((await secure("/api/files?path=BW", { cookie })).body).mount, inside);
			}
			await choose(cookie, "");
			assert.equal(JSON.parse((await secure("/api/files?path=Docs", { cookie })).body).mount, null);
			assert.equal(JSON.parse((await secure("/api/files?path=Docs/Study/BW", { cookie })).body).mount, "/srv/study/BW");
			await start({ ...MOUNT, LH_FILES_MOUNT_USER: "somebody-else" });
			await store.create("Anna", PASSWORD, { first: true });
			const stranger = await signInTo("Anna");
			await connect(stranger); await choose(stranger, "Docs/Study");
			assert.equal(openCloud.mount(store.list()[0]!.id), undefined, "another OpenCloud user's files");
		});

		it("manages files, and copies one for an agent that cannot reach it", async () => {
			await start();
			const anna = await store.create("Anna", PASSWORD, { first: true });
			await backend(anna);
			const cookie = await signInTo("Anna");
			await connect(cookie); await choose(cookie, "Private");
			const upload = await secure("/api/files/content?path=&name=a.bin", { method: "POST", cookie, body: Buffer.alloc(300_000, 7) });
			assert.deepEqual([upload.status, JSON.parse(upload.body).path], [200, "a.bin"]);
			const part = await secure("/api/files/content?path=a.bin", { cookie, headers: { Range: "bytes=0-9" } });
			assert.deepEqual([part.status, part.body.length, part.headers["x-content-type-options"]], [206, 10, "nosniff"]);
			const copy = JSON.parse((await secure("/api/files/attach?path=a.bin", { method: "POST", cookie })).body) as { owner: string; url: string; bytes: number; headers: Record<string, string> };
			assert.deepEqual([copy.owner, copy.url, copy.bytes, copy.headers["x-learnharness-gateway"]], ["Anna", "/api/uploads?name=a.bin", 300_000, anna.secret]);
			assert.equal((await secure("/api/files/attach?path=none.bin", { method: "POST", cookie })).status, 404);
			const remove = { method: "POST", cookie, body: Buffer.from(JSON.stringify({ action: "delete", path: "a.bin" })) };
			assert.equal((await secure("/api/files", { ...remove, headers: { Origin: "https://evil.example" } })).status, 403);
			assert.equal((await secure("/api/files", remove)).status, 200);
			assert.equal(JSON.parse((await secure("/api/files/trash", { cookie })).body).items.length, 1);
			assert.equal((await call("/api/files", {})).status, 401);
		});

		it("renews a token before it expires and removes it with the account", async () => {
			await start({}, { days: 30 });
			await store.create("Anna", PASSWORD, { first: true });
			const ben = await store.create("Ben", PASSWORD), cookie = await signInTo("Ben");
			await connect(cookie);
			const before = [...tokens];
			await openCloud.renew(store.list());
			assert.equal(tokens.size, 2);
			assert.notDeepEqual([...tokens], before);
			assert.equal((await choose(cookie, "Docs")).status, 200, "the new token works");
			const removed = await secure("/auth/accounts/delete", { method: "POST", form: { account: ben.id, current: PASSWORD }, cookie: await signInTo("Anna") });
			assert.equal(removed.status, 200);
			assert.deepEqual([...tokens], ["token"]);
		});
	});

	it("leaves study folder requests to the account on a server without OpenCloud", async () => {
		const account = await store.create("Anna", PASSWORD, { first: true });
		await backend(account);
		const cookie = (await login("Anna")).cookie;
		assert.equal(JSON.parse((await call("/api/files?status", { cookie })).body).owner, "Anna");
		assert.equal(JSON.parse((await call("/auth/account", { cookie })).body).openCloud, null);
	});
});

describe("sign-in limits", () => {
	const request = (peer: string, forwarded?: string) => ({ socket: { remoteAddress: peer }, headers: forwarded ? { "x-forwarded-for": forwarded } : {} }) as unknown as http.IncomingMessage;
	it("believes X-Forwarded-For only from a trusted proxy, and only its own entry", () => {
		const trusted = new Set(["10.0.0.2"]);
		assert.equal(clientAddress(request("::ffff:10.0.0.9", "1.2.3.4"), trusted), "10.0.0.9");
		assert.equal(clientAddress(request("::ffff:10.0.0.2", "1.2.3.4, 5.6.7.8"), trusted), "5.6.7.8");
		assert.equal(clientAddress(request("10.0.0.2", "unsinn"), trusted), "10.0.0.2");
	});
	it("counts an IPv6 household once and forgets after the window", () => {
		let now = 0;
		const limiter = new LoginLimiter(() => now);
		for (let i = 0; i < 10; i++) assert.equal(limiter.take(`2001:db8:0:1::${i.toString(16)}`), 0);
		assert(limiter.take("2001:db8::1:aaaa:bbbb:cccc:dddd") > 0);
		assert.equal(limiter.take("2001:db8:0:2::1"), 0);
		now = 16 * 60 * 1000;
		assert.equal(limiter.take("2001:db8:0:1::1"), 0);
	});
});

