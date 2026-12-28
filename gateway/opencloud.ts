/**
 * One OpenCloud connection per account. The learner signs in at OpenCloud
 * itself; the gateway never sees that password. What it keeps is an app token
 * that it creates with the sign-in, renews by itself and revokes when the
 * account disconnects. The token opens the whole OpenCloud account, so it
 * stays here and out of the account's LearnHarness, where agents run.
 */
import { createHash, randomBytes } from "node:crypto";
import * as path from "node:path";
import type { OpenCloudState } from "../lib/study-files.ts";
import { filesListResponse, mountedPath } from "../src/server/files.ts";
import { AccountError, readRecord, writeFileAtomic, type Account } from "./store.ts";

/** As registered in OpenCloud's idp.yaml (docs/self-hosting-linux.md). */
const CLIENT = "LearnHarness";
export const CALLBACK = "/auth/opencloud/callback";
const SIGN_IN_MS = 10 * 60 * 1000;
const MAX_SIGN_INS = 200;
const TOKEN_HOURS = 365 * 24;
const RENEW_MS = 60 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 20_000;

type Env = Record<string, string | undefined>;
interface Connection {
	/** The sign-in name at OpenCloud, also the user of the app token. */
	user: string;
	token: string;
	expires: string;
	/** Study folder in the personal space, "/" for all of it, null until chosen. */
	folder: string | null;
}
interface SignIn { session: string; account: string; verifier: string; redirect: string; url: string; until: number }

export class OpenCloudConnections {
	private file: string;
	private origin: string | null;
	private settings: Env;
	private log: (message: string) => void;
	private connections: Map<string, Connection>;
	private signIns = new Map<string, SignIn>();

	/** `settings`: LH_FILES_URL, and what the server mounts (LH_FILES_MOUNT*). */
	constructor(directory: string, settings: Env, log: (message: string) => void = console.log) {
		this.file = path.join(directory, "opencloud.json");
		this.origin = settings.LH_FILES_URL ? new URL(settings.LH_FILES_URL).origin : null;
		this.settings = settings;
		this.log = log;
		this.connections = new Map(Object.entries(readRecord<{ connections: Record<string, Connection> }>(this.file, { connections: {} }).connections));
	}

	private save() { writeFileAtomic(this.file, `${JSON.stringify({ version: 1, connections: Object.fromEntries(this.connections) }, null, "\t")}\n`); }

	/** For the request policy of src/server/desktop-access.ts. */
	get requestSettings(): Env { return { LH_ALLOWED_HOSTS: this.settings.LH_ALLOWED_HOSTS }; }

	/** Null when this server knows no OpenCloud. */
	state(account: string): OpenCloudState | null {
		if (!this.origin) return null;
		const connection = this.connections.get(account);
		return { user: connection?.user ?? null, folder: connection?.folder ?? null };
	}

	/** The settings of src/server/files.ts for one account; `whole` ignores its
	 * study folder, to choose one. Null when it is not connected. */
	files(account: string, { whole = false } = {}): Env | null {
		const connection = this.connections.get(account);
		if (!this.origin || !connection) return null;
		const mounted = connection.user === this.settings.LH_FILES_MOUNT_USER;
		return {
			...this.requestSettings,
			LH_FILES_URL: this.origin, LH_FILES_USER: connection.user, LH_FILES_TOKEN: connection.token,
			LH_FILES_ROOT: whole ? "/" : connection.folder ?? undefined,
			...(mounted ? { LH_FILES_MOUNT: this.settings.LH_FILES_MOUNT, LH_FILES_MOUNT_ROOT: this.settings.LH_FILES_MOUNT_ROOT } : {}),
		};
	}

	/** What this account's agent may read directly: never more than its study
	 * folder, and only of the OpenCloud user it has proved to be. */
	mount(account: string): string | undefined {
		const files = this.files(account);
		return files?.LH_FILES_ROOT ? mountedPath(files, "", { above: true }) ?? undefined : undefined;
	}

	// Signing in: OpenID Connect with PKCE, bound to the browser that began it.

	async begin(session: string, account: string, address: string): Promise<string> {
		if (!this.origin) throw new AccountError("This server has no OpenCloud.");
		const now = Date.now();
		for (const [key, entry] of this.signIns) if (entry.until < now) this.signIns.delete(key);
		if (this.signIns.size >= MAX_SIGN_INS) throw new AccountError("Too many sign-ins are open. Please try again later.");
		const { authorization_endpoint: endpoint } = await this.endpoints();
		const state = randomBytes(24).toString("base64url"), verifier = randomBytes(32).toString("base64url"), redirect = address + CALLBACK;
		const url = `${endpoint}?${new URLSearchParams({
			client_id: CLIENT, redirect_uri: redirect, response_type: "code", scope: "openid profile email", state,
			code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
		})}`;
		this.signIns.set(state, { session, account, verifier, redirect, url, until: now + SIGN_IN_MS });
		return state;
	}

	private signIn(state: string | null, session: string, account: string): SignIn {
		const entry = this.signIns.get(state ?? "");
		if (!entry || entry.session !== session || entry.account !== account || entry.until < Date.now()) throw new AccountError("This sign-in has expired. Please start it again.");
		return entry;
	}

	signInAddress(state: string | null, session: string, account: string): string { return this.signIn(state, session, account).url; }

	async finish(answer: URLSearchParams, session: string, account: Account): Promise<void> {
		const entry = this.signIn(answer.get("state"), session, account.id);
		this.signIns.delete(answer.get("state")!);
		const code = answer.get("code");
		if (!code) throw new AccountError("OpenCloud was not connected.");
		const { token_endpoint: endpoint } = await this.endpoints();
		const { access_token: access } = await this.ask<{ access_token?: string }>(endpoint, {
			method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: CLIENT, redirect_uri: entry.redirect, code, code_verifier: entry.verifier }),
		});
		const authorization = `Bearer ${access}`;
		const { onPremisesSamAccountName: user } = await this.ask<{ onPremisesSamAccountName?: string }>("/graph/v1.0/me", { headers: { authorization } });
		if (!access || !user) throw new Error("OpenCloud's sign-in named no user");
		const created = await this.createToken(authorization, account.name);
		const before = this.connections.get(account.id);
		this.connections.set(account.id, { user, ...created, folder: before?.user === user ? before.folder : null });
		this.save();
		if (before) await this.revoke(before);
		this.log(`account ${account.id} connected OpenCloud`);
	}

	async chooseFolder(account: string, folder: string): Promise<void> {
		const connection = this.connections.get(account);
		const files = this.files(account, { whole: true });
		if (!connection || !files) throw new AccountError("OpenCloud is not connected.");
		const listed = await filesListResponse(new Request(`http://gateway.invalid/api/files?${new URLSearchParams({ path: folder })}`), files);
		if (!listed.ok) throw new AccountError((await listed.json() as { error: string }).error);
		this.connections.set(account, { ...connection, folder: folder || "/" });
		this.save();
	}

	async disconnect(account: string): Promise<void> {
		const connection = this.connections.get(account);
		if (!connection) return;
		this.connections.delete(account);
		this.save();
		await this.revoke(connection);
		this.log(`account ${account} disconnected OpenCloud`);
	}

	/** Replaces tokens long before they expire. */
	async renew(accounts: readonly Account[]): Promise<void> {
		for (const account of accounts) {
			const connection = this.connections.get(account.id);
			if (!connection || Date.parse(connection.expires) - Date.now() > RENEW_MS) continue;
			try {
				const created = await this.createToken(basic(connection), account.name);
				if (this.connections.get(account.id) !== connection) { await this.revoke({ ...connection, ...created }); continue; }
				this.connections.set(account.id, { ...connection, ...created });
				this.save();
				await this.revoke(connection);
			} catch (error) { this.log(`could not renew the OpenCloud token of ${account.id}: ${(error as Error).message}`); }
		}
	}

	private async createToken(authorization: string, name: string): Promise<{ token: string; expires: string }> {
		const created = await this.ask<{ token?: string; expiration_date?: string }>(`/auth-app/tokens?${new URLSearchParams({ expiry: `${TOKEN_HOURS}h`, label: `LearnHarness: ${name}` })}`, { method: "POST", headers: { authorization } });
		if (!created.token || Number.isNaN(Date.parse(created.expiration_date ?? ""))) throw new Error("OpenCloud created no app token");
		return { token: created.token, expires: created.expiration_date! };
	}

	/** Best effort: the learner can also remove it in OpenCloud. */
	private async revoke(connection: Connection): Promise<void> {
		await this.send(`/auth-app/tokens?${new URLSearchParams({ token: connection.token })}`, { method: "DELETE", headers: { authorization: basic(connection) } })
			.catch((error: Error) => this.log(`could not remove an OpenCloud token: ${error.message}`));
	}

	private endpoints() { return this.ask<{ authorization_endpoint: string; token_endpoint: string }>("/.well-known/openid-configuration"); }
	private async send(address: string, init: RequestInit = {}): Promise<Response> {
		const response = await fetch(new URL(address, this.origin!), { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
		// The address can hold a token: only its path goes into a message.
		if (!response.ok) { await response.body?.cancel(); throw new Error(`OpenCloud answered ${response.status} to ${init.method ?? "GET"} ${new URL(address, this.origin!).pathname}`); }
		return response;
	}
	private async ask<T>(address: string, init?: RequestInit): Promise<T> { return await (await this.send(address, init)).json() as T; }
}

const basic = ({ user, token }: Connection) => `Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`;
