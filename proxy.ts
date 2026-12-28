import { NextResponse, type NextRequest } from "next/server";
import { apiRequestRefusal, gatewayRefusal } from "./src/server/desktop-access.ts";

/** Next also routes the percent-encoded spelling of a path. */
function isAPI(pathname: string): boolean {
	let decoded = pathname;
	try { decoded = decodeURIComponent(pathname); } catch { return true; }
	return /^\/+api(\/|$)/.test(decoded);
}

/** Protects API methods, including SSE and spending/settings routes. The
 * streamed document, upload and file routes enforce the identical request policy
 * inside their handlers, avoiding Next's silently truncated Proxy body clone.
 * Pages are checked only for the sign-in gateway, when there is one.
 * No public callback or worker bypass: legitimate self-HTTP still needs the capability. */
export function proxy(request: NextRequest) {
	const api = isAPI(request.nextUrl.pathname);
	const refusal = api ? apiRequestRefusal(request) : gatewayRefusal(request.headers);
	if (refusal) {
		return NextResponse.json(
			{ error: refusal },
			{ status: 403, headers: { "Cache-Control": "no-store" } },
		);
	}
	return NextResponse.next();
}

export const config = {
	// Keep /api itself covered; exempt only the exact streamed endpoints, not
	// the documents subtree or other plugin routes. Must remain static literals.
	// The last entry is every page; the built files hold no learning data.
	matcher: ["/api", "/api/((?!plugins/[^/]+/documents/markdown/?$|uploads/?$|files/content/?$).*)", "/((?!api/|api$|_next/static/).*)"],
};
