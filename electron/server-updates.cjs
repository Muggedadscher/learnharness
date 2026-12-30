"use strict";
/**
 * Updates for a build that names a server (package.json learnharnessServer):
 * they lie on that server behind the same sign-in as everything else, so the
 * updater, which has no session of its own, sends this app's sign-in along.
 * What it downloads installs only if it carries this app's own code signature
 * (Squirrel.Mac) and no lower version (scripts/build-connected-mac.sh).
 */
const SIGN_IN = "__Host-lh_session"; // SECURE_COOKIE in gateway/server.ts

/** Only over HTTPS: the sign-in must never travel in the clear. */
const updateFeed = (server) => server?.startsWith("https://") ? `${server}/auth/app/` : null;

/** The request header for exactly the feed's own site, or null when signed out. */
async function signInHeaders(session, feed) {
	const cookie = (await session.cookies.get({ url: feed, name: SIGN_IN }))[0];
	return cookie ? { Cookie: `${cookie.name}=${cookie.value}` } : null;
}

/** The switch in Settings is saved on the server this app shows. As with the
 * local file, only an explicit false opts out. */
async function serverWantsUpdates(session, server) {
	try {
		const response = await session.fetch(`${server}/api/settings`, { signal: AbortSignal.timeout(10_000) });
		return (await response.json())?.settings?.general?.autoUpdate !== false;
	} catch { return true; }
}

module.exports = { updateFeed, signInHeaders, serverWantsUpdates };
