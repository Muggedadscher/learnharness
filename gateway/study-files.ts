/**
 * The study folder's requests (src/server/files.ts), answered by the gateway:
 * the OpenCloud token opens the owner's whole account, so it stays out of the
 * account instances, where agents run.
 */
import type * as http from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { apiRequestRefusal } from "../src/server/desktop-access.ts";
import { filesChangeResponse, filesConfigured, filesContentResponse, filesListResponse, filesTrashResponse, filesUploadResponse } from "../src/server/files.ts";

type Env = Record<string, string | undefined>;
const ROUTES: Record<string, (request: Request, env: Env) => Promise<Response>> = {
	"GET /api/files": filesListResponse,
	"POST /api/files": filesChangeResponse,
	"GET /api/files/trash": filesTrashResponse,
	"GET /api/files/content": filesContentResponse,
	"POST /api/files/content": filesUploadResponse,
};

/** Null when the request is not for the study folder or none is connected. */
export function studyFileRoute(method: string | undefined, pathname: string, env: Env) {
	const route = `${method} ${pathname.replace(/\/$/, "")}`;
	return filesConfigured(env) && Object.hasOwn(ROUTES, route) ? ROUTES[route]! : null;
}

export async function answerStudyFiles(route: NonNullable<ReturnType<typeof studyFileRoute>>, incoming: http.IncomingMessage, response: http.ServerResponse, protocol: "http" | "https", env: Env): Promise<void> {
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
	const answer = refusal ? Response.json({ error: refusal }, { status: 403 }) : await route(request, { ...env, LH_GATEWAY_SECRET: undefined });
	if (response.destroyed) return void await answer.body?.cancel().catch(() => undefined);
	// An answer given before the whole upload arrived ends the connection.
	if (!incoming.complete) response.setHeader("Connection", "close");
	response.writeHead(answer.status, { ...Object.fromEntries(answer.headers), "x-accel-buffering": "no" });
	if (!answer.body) return void response.end();
	// Fails when the phone or the storage breaks off; both ends are closed then.
	await pipeline(Readable.fromWeb(answer.body as unknown as ReadableStream), response).catch(() => undefined);
}
