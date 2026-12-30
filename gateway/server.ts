/**
 * The sign-in gateway: the only port other devices reach. It answers /auth/*
 * itself and passes everything else to the signed-in account's own
 * LearnHarness on the loopback interface.
 */
import * as http from "node:http";
import { AccountError, SESSION_TTL_MS, type Account, type Session, type Store } from "./store.ts";
import type { Instances } from "./instances.ts";
import { deviceName, LOOK_COOKIE, loginPage, messagePage, setupPage, startingPage } from "./pages.ts";
import { answerFont } from "./fonts.ts";
import { answerAppUpdate } from "./app-updates.ts";
import { clientAddress, LoginLimiter } from "./rate-limit.ts";
import { CALLBACK, OpenCloudConnections } from "./opencloud.ts";
import { studyFileRoute } from "./study-files.ts";

export const GATEWAY_HEADER = "x-learnharness-gateway";
const COOKIE = "lh_session";
const SECURE_COOKIE = `__Host-${COOKIE}`;
const MAX_FORM_BYTES = 16 * 1024;
const MAX_WAITING_LOGINS = 20;
const RESTART_MS = 30_000;
const UPLOAD_MS = 30 * 60 * 1000;
/** The Home Screen fetches these without a cookie. They hold nothing private;
 * the manifest stays closed because the app uses it to notice a lost sign-in. */
const PUBLIC_FILES = new Set(["/apple-icon.png", "/icon-512.png", "/favicon.ico"]);
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);

export interface GatewayOptions {
	store: Store;
	instances: Instances;
	/** Addresses of the reverse proxies in front, e.g. Nginx Proxy Manager. */
	trustedProxies?: ReadonlySet<string>;
	/** Refuse plain HTTP once an HTTPS address exists. */
	httpsOnly?: boolean;
	/** Each account's own OpenCloud; without it, no account has a study folder. */
	openCloud?: OpenCloudConnections;
	/** Folder with the Mac app's updates (learnharness-publish-app). */
	appUpdates?: string;
	log?: (message: string) => void;
}

class HttpError extends Error {
	readonly status: number;
	constructor(status: number, message: string) { super(message); this.status = status; }
}

/** Only a path on this server: never another site, never an auth page. */
export function safeNext(raw: string | null): string {
	if (!raw?.startsWith("/")) return "/";
	try {
		const url = new URL(raw, "http://gateway.invalid");
		if (url.origin !== "http://gateway.invalid" || /^\/+auth(\/|$)/i.test(url.pathname) || url.pathname.startsWith("//")) return "/";
		return url.pathname + url.search;
	} catch { return "/"; }
}

function privateAddress(address: string): boolean {
	return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(address) || address === "::1" || /^f[cd]/i.test(address) || /^fe[89ab]/i.test(address);
}

function withoutHopByHop(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
	const named = String(headers.connection ?? "").toLowerCase().split(",").map((name) => name.trim());
	return Object.fromEntries(Object.entries(headers).filter(([name, value]) => value !== undefined && !HOP_BY_HOP.has(name) && !named.includes(name)));
}

export function createGateway({ store, instances, trustedProxies = new Set(), httpsOnly = false, appUpdates, log = console.log, openCloud = new OpenCloudConnections(store.directory, {}, log) }: GatewayOptions): http.Server {
	const limiter = new LoginLimiter();
	const live = new Map<http.ServerResponse, { token: string; account: string }>();
	const startedAt = new Map<string, number>();
	let waiting = 0;
	let queue: Promise<unknown> = Promise.resolve();

	/** One password check at a time: each needs 32 MB and a full core. */
	async function checkPassword(name: string, password: string): Promise<Account | null> {
		if (waiting >= MAX_WAITING_LOGINS) throw new HttpError(503, "Too many sign-ins are waiting. Please try again in a moment.");
		waiting++;
		const result = queue.then(() => store.authenticate(name, password));
		queue = result.catch(() => undefined);
		try { return await result; } finally { waiting--; }
	}

	const isHttps = (request: http.IncomingMessage) => {
		if (!trustedProxies.has((request.socket.remoteAddress ?? "").replace(/^::ffff:/i, ""))) return false;
		return String(request.headers["x-forwarded-proto"] ?? "").split(",").at(-1)!.trim() === "https";
	};
	function readCookie(request: http.IncomingMessage, wanted: string): string | undefined {
		for (const part of (request.headers.cookie ?? "").split(";")) {
			const [name, value] = part.trim().split("=", 2);
			if (name === wanted && value) return value;
		}
	}
	const readToken = (request: http.IncomingMessage) => readCookie(request, isHttps(request) ? SECURE_COOKIE : COOKIE);
	const context = (request: http.IncomingMessage) => ({ look: readCookie(request, LOOK_COOKIE) });
	function cookie(request: http.IncomingMessage, token: string | null): string {
		const secure = isHttps(request);
		return `${secure ? SECURE_COOKIE : COOKIE}=${token ?? ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_TTL_MS / 1000 : 0}${secure ? "; Secure" : ""}`;
	}
	function signedIn(request: http.IncomingMessage): { token: string; session: Session; account: Account } | null {
		const token = readToken(request);
		const session = token ? store.session(token) : undefined;
		const account = session && store.get(session.active);
		return token && session && account && !account.locked ? { token, session, account } : null;
	}
	/** Streams opened before a sign-out or switch must not keep running. */
	function closeStale() {
		for (const [response, { token, account }] of live) {
			const session = store.session(token);
			if (session?.active !== account || store.get(account)?.locked !== false) response.destroy();
		}
	}

	const send = (response: http.ServerResponse, status: number, type: string, body: string, headers: http.OutgoingHttpHeaders = {}) => {
		response.writeHead(status, {
			"Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store",
			"Content-Security-Policy": "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
			"X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", ...headers,
		});
		response.end(body);
	};
	const html = (response: http.ServerResponse, status: number, body: string, headers?: http.OutgoingHttpHeaders) => send(response, status, "text/html; charset=utf-8", body, headers);
	const json = (response: http.ServerResponse, status: number, body: unknown, headers?: http.OutgoingHttpHeaders) => send(response, status, "application/json", JSON.stringify(body), headers);
	const redirect = (response: http.ServerResponse, location: string, headers: http.OutgoingHttpHeaders = {}) => {
		response.writeHead(303, { Location: location, "Cache-Control": "no-store", "Content-Length": 0, ...headers });
		response.end();
	};
	const acceptsPage = (request: http.IncomingMessage) => String(request.headers.accept ?? "").includes("text/html");
	const wantsPage = (request: http.IncomingMessage) => (request.method === "GET" || request.method === "HEAD") && acceptsPage(request);
	/** Where to go next: a form follows it itself, the app's settings read it. */
	const go = (request: http.IncomingMessage, response: http.ServerResponse, next: string, headers?: http.OutgoingHttpHeaders) => acceptsPage(request) ? redirect(response, next, headers) : json(response, 200, { next }, headers);

	function checkSameOrigin(request: http.IncomingMessage) {
		const site = request.headers["sec-fetch-site"];
		let sameOrigin = false;
		try { sameOrigin = new URL(request.headers.origin ?? "").host === String(request.headers.host).toLowerCase(); } catch { /* missing or "null" */ }
		if ((site !== undefined && site !== "same-origin") || !(sameOrigin || (site === "same-origin" && request.headers.origin === undefined))) throw new HttpError(403, "This request came from another site.");
	}
	async function readForm(request: http.IncomingMessage): Promise<URLSearchParams> {
		if (!String(request.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) throw new HttpError(415, "This format is not supported.");
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of request as AsyncIterable<Buffer>) {
			size += chunk.length;
			if (size > MAX_FORM_BYTES) throw new HttpError(413, "The input is too large.");
			chunks.push(chunk);
		}
		return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
	}
	const waitText = (seconds: number) => `Too many wrong attempts. Please try again in ${Math.ceil(seconds / 60)} minutes.`;

	/** What the app's account settings show (components/settings/account-section.tsx). */
	function overview(id: string, session: Session) {
		const { name, admin } = store.get(id)!;
		return {
			id, name, admin, openCloud: openCloud.state(id),
			signedIn: store.list().filter((entry) => entry.id !== id && session.accounts.includes(entry.id)).map((entry) => ({ id: entry.id, name: entry.name })),
			accounts: admin ? store.list().filter((entry) => entry.id !== id).map((entry) => ({ id: entry.id, name: entry.name, locked: entry.locked })) : [],
			devices: store.devices(id).map((device) => ({ name: deviceName(device.device), seenAt: device.seenAt, current: device === session })),
		};
	}

	async function startInstance(account: Account): Promise<void> {
		startedAt.set(account.id, Date.now());
		try { await instances.start(account); }
		catch (error) { log(`could not start instance ${account.id}: ${(error as Error).message}`); }
	}

	/** Its own errors are for the learner; anything else is a technical one. */
	async function withOpenCloud<T>(work: () => Promise<T>): Promise<T> {
		try { return await work(); }
		catch (error) {
			if (error instanceof AccountError) throw error;
			log(`OpenCloud: ${(error as Error).message}`);
			throw new AccountError("OpenCloud did not answer as expected. Please try again.");
		}
	}
	/** What the agent may read follows the study folder. */
	async function applyMount(account: Account, before: string | undefined) {
		if (openCloud.mount(account.id) === before) return;
		// Its open pages' event streams would hold up the restart until systemd gives up.
		for (const [response, { account: id }] of live) if (id === account.id) response.destroy();
		await startInstance(account);
	}

	async function auth(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<void> {
		const route = `${request.method === "HEAD" ? "GET" : request.method} ${url.pathname.replace(/\/$/, "") || "/"}`;
		const address = clientAddress(request, trustedProxies);
		const empty = store.list().length === 0;
		const current = signedIn(request);

		if (route === "GET /auth/me") {
			if (!current) return json(response, 401, { error: "signed-out" });
			return json(response, 200, { id: current.account.id, name: current.account.name });
		}
		if (route === "GET /auth/setup" || route === "POST /auth/setup") {
			if (!empty) return redirect(response, "/auth/login");
			// A proxy nobody has declared yet makes the whole internet look like home.
			const undeclared = request.headers["x-forwarded-for"] !== undefined && !trustedProxies.has((request.socket.remoteAddress ?? "").replace(/^::ffff:/i, ""));
			if (undeclared || !privateAddress(address)) throw new HttpError(403, "The first account can only be created from the home network.");
			if (request.method !== "POST") return html(response, 200, setupPage(context(request)));
			checkSameOrigin(request);
			const form = await readForm(request);
			const name = form.get("name") ?? "";
			try {
				const account = await store.create(name, form.get("password") ?? "", { first: true });
				log(`first account ${account.id} created`);
				void startInstance(account);
				return redirect(response, "/", { "Set-Cookie": cookie(request, store.signIn(account.id, request.headers["user-agent"] ?? "")) });
			} catch (error) {
				if (!(error instanceof AccountError)) throw error;
				return html(response, 400, setupPage({ error: error.message, name, ...context(request) }));
			}
		}
		if (empty) return redirect(response, "/auth/setup");
		if (route === "GET /auth/login") {
			const add = url.searchParams.get("add") === "1" && current !== null;
			const next = safeNext(url.searchParams.get("next"));
			return current && !add ? redirect(response, next) : html(response, 200, loginPage({ next, add, ...context(request) }));
		}
		if (route === "POST /auth/login") {
			checkSameOrigin(request);
			const form = await readForm(request);
			const name = form.get("name") ?? "", next = safeNext(form.get("next")), add = form.get("add") === "1" && current !== null;
			const wait = limiter.take(address);
			if (wait) return html(response, 429, loginPage({ error: waitText(wait), name, next, add, ...context(request) }), { "Retry-After": wait });
			const account = await checkPassword(name, form.get("password") ?? "");
			if (!account) {
				log(`failed sign-in from ${address}`);
				return html(response, 401, loginPage({ error: "Wrong name or password.", name, next, add, ...context(request) }));
			}
			limiter.succeed(address);
			const token = store.signIn(account.id, request.headers["user-agent"] ?? "", current?.token);
			log(`account ${account.id} signed in from ${address}`);
			closeStale();
			return redirect(response, next, { "Set-Cookie": cookie(request, token) });
		}
		if (route === "POST /auth/logout") {
			checkSameOrigin(request);
			const token = readToken(request);
			if (token) store.signOut(token);
			closeStale();
			return go(request, response, "/auth/login", { "Set-Cookie": cookie(request, null) });
		}

		if (!current) return wantsPage(request) ? redirect(response, "/auth/login") : json(response, 401, { error: "Please sign in again." });
		const { account, token, session } = current;
		if (route === "GET /auth") return redirect(response, "/");
		if (appUpdates && route.startsWith("GET /auth/app/")) {
			// Signing the device out also ends its download.
			live.set(response, { token, account: account.id });
			response.on("close", () => live.delete(response));
			if (await answerAppUpdate(appUpdates, url.pathname.slice("/auth/app/".length), request, response)) return;
			throw new HttpError(404, "There is no such app version.");
		}
		if (route === "GET /auth/account") return json(response, 200, overview(account.id, session));
		if (route === "GET /auth/opencloud/start" || route === `GET ${CALLBACK}`) {
			try {
				if (route === "GET /auth/opencloud/start") return redirect(response, openCloud.signInAddress(url.searchParams.get("state"), token, account.id));
				const before = openCloud.mount(account.id);
				await withOpenCloud(() => openCloud.finish(url.searchParams, token, account));
				await applyMount(account, before);
				return redirect(response, "/files");
			} catch (error) {
				if (!(error instanceof AccountError)) throw error;
				return html(response, 400, messagePage("OpenCloud is not connected", error.message, context(request)));
			}
		}
		const done = () => json(response, 200, overview(account.id, session));
		if (request.method !== "POST") throw new HttpError(404, "This page does not exist.");
		checkSameOrigin(request);
		const form = await readForm(request);
		/** A stolen open tab must not be enough to take over accounts. */
		const confirm = async () => {
			const wait = limiter.take(address);
			if (wait) throw new AccountError(waitText(wait));
			if (!await checkPassword(account.name, form.get("current") ?? "")) throw new AccountError("Your own password is wrong.");
			limiter.succeed(address);
		};
		try {
			if (route === "POST /auth/switch") {
				const id = form.get("account") ?? "";
				if (store.get(id)?.locked !== false || !store.switchTo(token, id)) throw new AccountError("This account is not signed in here.");
				closeStale();
				return go(request, response, "/");
			}
			if (route === "POST /auth/logout-all") {
				store.signOutEverywhere(account.id);
				closeStale();
				return go(request, response, "/auth/login", store.session(token) ? {} : { "Set-Cookie": cookie(request, null) });
			}
			if (route === "POST /auth/password") {
				await confirm();
				await store.setPassword(account.id, form.get("password") ?? "");
				store.signOutEverywhere(account.id, token);
				closeStale();
				return done();
			}
			if (route.startsWith("POST /auth/opencloud/")) {
				const before = openCloud.mount(account.id);
				switch (route) {
					case "POST /auth/opencloud/connect": {
						// OpenCloud's sign-in returns only to a registered https address.
						if (!isHttps(request)) throw new AccountError("Please open LearnHarness at its https address to connect OpenCloud.");
						const state = await withOpenCloud(() => openCloud.begin(token, account.id, `https://${request.headers.host}`));
						return go(request, response, `/auth/opencloud/start?${new URLSearchParams({ state })}`);
					}
					case "POST /auth/opencloud/folder":
						await withOpenCloud(() => openCloud.chooseFolder(account.id, form.get("path") ?? ""));
						break;
					case "POST /auth/opencloud/disconnect":
						await openCloud.disconnect(account.id);
						break;
					default: throw new HttpError(404, "This page does not exist.");
				}
				await applyMount(account, before);
				return done();
			}
			if (!account.admin) throw new HttpError(403, "Only an account that manages the others may do this.");
			if (route === "POST /auth/accounts") {
				const created = await store.create(form.get("name") ?? "", form.get("password") ?? "");
				log(`account ${created.id} created by ${account.id}`);
				void startInstance(created);
				return done();
			}
			const target = store.get(form.get("account") ?? "");
			if (!target) throw new AccountError("This account no longer exists.");
			if (target.id === account.id) throw new AccountError("This does not work with your own account.");
			switch (route) {
				case "POST /auth/accounts/lock":
					store.setLocked(target.id, true);
					closeStale();
					await instances.stop(target).catch((error: Error) => log(`could not stop instance ${target.id}: ${error.message}`));
					return done();
				case "POST /auth/accounts/unlock":
					store.setLocked(target.id, false);
					void startInstance(target);
					return done();
				case "POST /auth/accounts/reset":
					await confirm();
					await store.setPassword(target.id, form.get("password") ?? "");
					store.signOutEverywhere(target.id);
					closeStale();
					return done();
				case "POST /auth/accounts/delete":
					await confirm();
					// Lock first: if setting the data aside fails, the account is still there to retry.
					store.setLocked(target.id, true);
					closeStale();
					try { await instances.remove(target); }
					catch (error) {
						log(`could not remove instance ${target.id}: ${(error as Error).message}`);
						throw new AccountError(`${target.name} is locked, but the data could not be removed. Please try again.`);
					}
					store.remove(target.id);
					await openCloud.disconnect(target.id);
					log(`account ${target.id} removed by ${account.id}`);
					return done();
			}
			throw new HttpError(404, "This page does not exist.");
		} catch (error) {
			if (!(error instanceof AccountError)) throw error;
			return json(response, 400, { error: error.message });
		}
	}

	function forward(request: http.IncomingMessage, response: http.ServerResponse, account: Account, token: string): void {
		const headers = withoutHopByHop(request.headers);
		for (const name of Object.keys(headers)) if (name.startsWith("x-forwarded-") || name === "forwarded" || name === "x-real-ip") delete headers[name];
		headers[GATEWAY_HEADER] = account.secret;
		headers["x-forwarded-proto"] = isHttps(request) ? "https" : "http";
		headers["x-forwarded-for"] = clientAddress(request, trustedProxies);
		const cookies = (request.headers.cookie ?? "").split(";").map((part) => part.trim()).filter((part) => part && ![COOKIE, SECURE_COOKIE].includes(part.split("=", 1)[0]!));
		if (cookies.length) headers.cookie = cookies.join("; "); else delete headers.cookie;

		live.set(response, { token, account: account.id });
		const upstream = http.request({ host: "127.0.0.1", port: account.port, method: request.method, path: request.url, headers, agent: false }, (answer) => {
			const answerHeaders = withoutHopByHop(answer.headers);
			// Turn streams and events must reach the phone at once, whatever nginx is set to.
			answerHeaders["x-accel-buffering"] = "no";
			answerHeaders["x-frame-options"] ??= "SAMEORIGIN";
			response.writeHead(answer.statusCode ?? 502, answer.statusMessage, answerHeaders);
			// The first event-stream bytes can take a while; its headers open the page.
			response.flushHeaders();
			answer.on("error", () => response.destroy());
			answer.pipe(response);
		});
		upstream.on("error", (error: NodeJS.ErrnoException) => {
			if (response.headersSent) return void response.destroy();
			if (response.destroyed) return;
			request.resume();
			if (error.code !== "ECONNREFUSED") {
				log(`instance ${account.id}: ${error.message}`);
				return json(response, 502, { error: "LearnHarness did not answer. Please try again." });
			}
			if (Date.now() - (startedAt.get(account.id) ?? 0) > RESTART_MS) void startInstance(account);
			if (wantsPage(request)) html(response, 503, startingPage(context(request)), { "Retry-After": 2 });
			else json(response, 503, { error: "LearnHarness is starting. Please try again." }, { "Retry-After": 2 });
		});
		response.on("close", () => { live.delete(response); upstream.destroy(); });
		request.on("error", () => upstream.destroy());
		request.pipe(upstream);
	}

	const server = http.createServer((request, response) => {
		void (async () => {
			const url = new URL(request.url?.startsWith("/") ? `http://gateway.invalid${request.url}` : "http://gateway.invalid/auth/none");
			if (url.pathname === "/auth/health") return json(response, 200, { ok: true });
			if (url.pathname.startsWith("/auth/fonts/") && request.method === "GET") return answerFont(url.pathname.slice("/auth/fonts/".length), response);
			if (httpsOnly && !isHttps(request)) throw new HttpError(403, "Please use the https address.");
			if (url.pathname === "/auth" || url.pathname.startsWith("/auth/")) return await auth(request, response, url);
			const current = signedIn(request);
			const fileRoute = current && studyFileRoute(request, url, current.account, openCloud);
			if (current && fileRoute) {
				live.set(response, { token: current.token, account: current.account.id });
				response.on("close", () => live.delete(response));
				return await fileRoute(isHttps(request) ? "https" : "http", response);
			}
			if (current) return forward(request, response, current.account, current.token);
			if (PUBLIC_FILES.has(url.pathname) && request.method === "GET") {
				const any = store.list().find((account) => !account.locked);
				if (any) return forward(request, response, any, "");
			}
			if (!wantsPage(request)) return json(response, 401, { error: "Please sign in again." });
			redirect(response, `/auth/login?next=${encodeURIComponent(safeNext(request.url ?? "/"))}`);
		})().catch((error: unknown) => {
			if (response.headersSent) return void response.destroy();
			const known = error instanceof HttpError;
			if (!known) log(`request failed: ${(error as Error).stack ?? error}`);
			response.setHeader("Connection", "close");
			const status = known ? error.status : 500, text = known ? error.message : "Something went wrong on the server.";
			if (acceptsPage(request)) html(response, status, messagePage("That did not work", text, context(request)));
			else json(response, status, { error: text });
		});
	});
	server.requestTimeout = UPLOAD_MS;
	server.headersTimeout = 30_000;
	return server;
}
