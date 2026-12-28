/**
 * The study folder's requests (src/server/files.ts), answered by the gateway
 * with the account's own OpenCloud connection (gateway/opencloud.ts).
 */
import * as http from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { MAX_UPLOAD_BYTES, UPLOAD_TOO_LARGE_MESSAGE } from "../lib/upload-limits.ts";
import { studyName } from "../lib/study-files.ts";
import { apiRequestRefusal } from "../src/server/desktop-access.ts";
import { filesChangeResponse, filesConfigured, filesContentResponse, filesListResponse, filesTrashResponse, filesUploadResponse } from "../src/server/files.ts";
import type { OpenCloudConnections } from "./opencloud.ts";
import type { Account } from "./store.ts";

type Env = Record<string, string | undefined>;
type Route = (request: Request, env: Env, account: Account) => Promise<Response>;
const ROUTES: Record<string, Route> = {
	"GET /api/files": filesListResponse,
	"POST /api/files": filesChangeResponse,
	"GET /api/files/trash": filesTrashResponse,
	"GET /api/files/content": filesContentResponse,
	"POST /api/files/content": filesUploadResponse,
	"POST /api/files/attach": attachResponse,
};

/** POST /api/files/attach?path=FILE: a copy among the account's own uploads,
 * for an agent that has no mount of this study folder. */
async function attachResponse(request: Request, env: Env, account: Account): Promise<Response> {
	const file = new URL(request.url).searchParams.get("path") ?? "";
	const content = await filesContentResponse(new Request(`${new URL(request.url).origin}/api/files/content?${new URLSearchParams({ path: file })}`, { headers: { host: request.headers.get("host") ?? "" }, signal: request.signal }), env);
	if (!content.ok) return content;
	const length = Number(content.headers.get("content-length") ?? NaN);
	if (!content.body || !(length <= MAX_UPLOAD_BYTES)) {
		await content.body?.cancel();
		return Response.json({ error: UPLOAD_TOO_LARGE_MESSAGE }, { status: 413 });
	}
	const origin = request.headers.get("origin");
	const headers = {
		host: request.headers.get("host") ?? "", ...(origin ? { origin } : {}), "content-type": "application/octet-stream", "content-length": length,
		"x-learnharness-gateway": account.secret, "x-forwarded-proto": new URL(request.url).protocol.slice(0, -1),
	};
	return await new Promise<Response>((resolve, reject) => {
		const upstream = http.request({ host: "127.0.0.1", port: account.port, method: "POST", path: `/api/uploads?${new URLSearchParams({ name: studyName(file) })}`, headers, agent: false, signal: request.signal }, (answer) => {
			resolve(new Response(Readable.toWeb(answer) as unknown as BodyInit, { status: answer.statusCode ?? 502, headers: { "content-type": "application/json", "cache-control": "no-store" } }));
		});
		upstream.on("error", reject);
		pipeline(Readable.fromWeb(content.body as unknown as ReadableStream), upstream).catch(reject);
	});
}

/** Null when the request is not for the study folder or none is connected. */
export function studyFileRoute(request: http.IncomingMessage, url: URL, account: Account, openCloud: OpenCloudConnections): ((protocol: "http" | "https", response: http.ServerResponse) => Promise<void>) | null {
	const name = `${request.method} ${url.pathname.replace(/\/$/, "")}`;
	const state = openCloud.state(account.id);
	if (!state || !Object.hasOwn(ROUTES, name)) return null;
	if (name === "GET /api/files" && url.searchParams.has("status")) {
		return (_protocol, response) => answer(async () => Response.json({ configured: state.folder !== null, openCloud: state }, { headers: { "Cache-Control": "no-store" } }), request, response, "http", openCloud.requestSettings, account);
	}
	// Choosing the study folder shows the folders around it, and only shows them.
	const env = openCloud.files(account.id, { whole: name === "GET /api/files" && url.searchParams.has("whole") });
	return env && filesConfigured(env) ? (protocol, response) => answer(ROUTES[name]!, request, response, protocol, env, account) : null;
}

async function answer(route: Route, incoming: http.IncomingMessage, response: http.ServerResponse, protocol: "http" | "https", env: Env, account: Account): Promise<void> {
	const aborted = new AbortController();
	response.on("close", () => aborted.abort());
	const headers = new Headers();
	for (const name of ["host", "origin", "sec-fetch-site", "content-type", "content-length", "range"]) {
		const value = incoming.headers[name];
		if (typeof value === "string") headers.set(name, value);
	}
	const request = new Request(new URL(incoming.url!, `${protocol}://${incoming.headers.host}`), {
		method: incoming.method, headers, signal: aborted.signal,
		...(incoming.method === "POST" ? { body: Readable.toWeb(incoming) as unknown as BodyInit, duplex: "half" } : {}),
	} as RequestInit);
	const refusal = apiRequestRefusal(request, { LH_ALLOWED_HOSTS: env.LH_ALLOWED_HOSTS });
	const result = refusal ? Response.json({ error: refusal }, { status: 403 }) : await route(request, env, account);
	if (response.destroyed) return void await result.body?.cancel().catch(() => undefined);
	// An answer given before the whole upload arrived ends the connection.
	if (!incoming.complete) response.setHeader("Connection", "close");
	response.writeHead(result.status, { ...Object.fromEntries(result.headers), "x-accel-buffering": "no" });
	if (!result.body) return void response.end();
	// Fails when the phone or the storage breaks off; both ends are closed then.
	await pipeline(Readable.fromWeb(result.body as unknown as ReadableStream), response).catch(() => undefined);
}
