/**
 * Accounts and signed-in devices. Two small JSON files, readable only by the
 * gateway user. Passwords are scrypt hashes; a session file holds only the
 * SHA-256 of each cookie, so a leaked backup cannot sign anyone in.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export interface Account {
	id: string;
	name: string;
	passwordHash: string;
	admin: boolean;
	locked: boolean;
	/** Loopback port of this account's own LearnHarness. */
	port: number;
	/** Proves to that LearnHarness that a request came through the gateway. */
	secret: string;
	createdAt: string;
}

export interface Session {
	/** Accounts this device has proved the password for; switching is free among them. */
	accounts: string[];
	active: string;
	createdAt: number;
	seenAt: number;
	device: string;
}

export class AccountError extends Error {}

export const SESSION_TTL_MS = 60 * 24 * 60 * 60 * 1000;
export const MIN_PASSWORD = 10;
const MAX_PASSWORD = 256;
const FIRST_PORT = 41_000;
const LAST_PORT = 41_999;
const TOUCH_MS = 60 * 60 * 1000;
const SCRYPT = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function derive(password: string, salt: Buffer, { N, r, p } = SCRYPT): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scrypt(password.normalize("NFKC"), salt, 32, { N, r, p, maxmem: SCRYPT.maxmem }, (error, key) => error ? reject(error) : resolve(key));
	});
}

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	const key = await derive(password, salt);
	return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
	const [kind, N, r, p, salt, key] = encoded.split("$");
	if (kind !== "scrypt" || !salt || !key) return false;
	const wanted = Buffer.from(key, "base64url");
	const actual = await derive(password, Buffer.from(salt, "base64url"), { ...SCRYPT, N: Number(N), r: Number(r), p: Number(p) });
	return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Write, flush, rename: a crash leaves the old file or the new one, never half. */
export function writeFileAtomic(file: string, text: string): void {
	const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
	const fd = fs.openSync(temp, "wx", 0o600);
	try {
		try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
		fs.renameSync(temp, file);
	} catch (error) {
		fs.rmSync(temp, { force: true });
		throw error;
	}
}

/** Only a missing file means "nothing yet". A damaged one stops the gateway:
 * treating it as empty would reopen the first-run setup. */
function readRecord<T>(file: string, empty: T): T {
	let text: string;
	try { text = fs.readFileSync(file, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
		throw error;
	}
	return JSON.parse(text) as T;
}

const nameKey = (name: string) => name.normalize("NFKC").trim().toLowerCase();
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

function checkName(name: string): string {
	const clean = name.normalize("NFKC").trim();
	if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,31}$/u.test(clean)) throw new AccountError("Der Name darf 1 bis 32 Zeichen haben: Buchstaben, Ziffern, Leerzeichen, Punkt, Binde- und Unterstrich.");
	return clean;
}

function checkPassword(password: string): void {
	if (password.length < MIN_PASSWORD) throw new AccountError(`Das Passwort braucht mindestens ${MIN_PASSWORD} Zeichen.`);
	if (password.length > MAX_PASSWORD) throw new AccountError("Das Passwort ist zu lang.");
}

export class Store {
	readonly directory: string;
	private accounts: Account[];
	private sessions: Map<string, Session>;
	private dummyHash = hashPassword(randomBytes(16).toString("hex"));

	constructor(directory: string) {
		this.directory = directory;
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		this.accounts = readRecord<{ accounts: Account[] }>(this.file("accounts.json"), { accounts: [] }).accounts;
		if (!Array.isArray(this.accounts)) throw new Error("accounts.json is damaged");
		this.sessions = new Map(Object.entries(readRecord<{ sessions: Record<string, Session> }>(this.file("sessions.json"), { sessions: {} }).sessions));
	}

	private file(name: string) { return path.join(this.directory, name); }
	private commitAccounts(next: Account[]) {
		writeFileAtomic(this.file("accounts.json"), `${JSON.stringify({ version: 1, accounts: next }, null, "\t")}\n`);
		this.accounts = next;
	}
	private saveSessions() {
		const now = Date.now();
		for (const [key, session] of this.sessions) if (now - session.seenAt > SESSION_TTL_MS) this.sessions.delete(key);
		writeFileAtomic(this.file("sessions.json"), `${JSON.stringify({ version: 1, sessions: Object.fromEntries(this.sessions) })}\n`);
	}

	list(): readonly Account[] { return this.accounts; }
	get(id: string): Account | undefined { return this.accounts.find((account) => account.id === id); }

	private require(id: string): Account {
		const account = this.get(id);
		if (!account) throw new AccountError("Dieses Konto gibt es nicht mehr.");
		return account;
	}
	private checkFree(name: string) {
		if (this.accounts.some((account) => nameKey(account.name) === nameKey(name))) throw new AccountError("Diesen Namen gibt es schon.");
	}
	private checkAdminLeft(without: string) {
		if (!this.accounts.some((account) => account.id !== without && account.admin && !account.locked)) throw new AccountError("Mindestens ein offenes Verwalter-Konto muss bleiben.");
	}

	/** The first account always manages the others. */
	async create(rawName: string, password: string, { first = false }: { first?: boolean } = {}): Promise<Account> {
		const name = checkName(rawName);
		checkPassword(password);
		const passwordHash = await hashPassword(password);
		// Checked after the slow hash: two requests at once must not both pass.
		if (first && this.accounts.length > 0) throw new AccountError("Es gibt schon ein Konto.");
		this.checkFree(name);
		const used = new Set(this.accounts.map((account) => account.port));
		let port = FIRST_PORT;
		while (used.has(port)) port++;
		if (port > LAST_PORT) throw new AccountError("Es sind keine weiteren Konten möglich.");
		const account: Account = {
			id: `a${randomBytes(5).toString("hex")}`, name, passwordHash, admin: first, locked: false, port,
			secret: randomBytes(32).toString("hex"), createdAt: new Date().toISOString(),
		};
		this.commitAccounts([...this.accounts, account]);
		return account;
	}

	private change(id: string, patch: Partial<Account>): Account {
		const account = { ...this.require(id), ...patch };
		this.commitAccounts(this.accounts.map((entry) => entry.id === id ? account : entry));
		return account;
	}
	async setPassword(id: string, password: string): Promise<void> {
		checkPassword(password);
		this.require(id);
		const passwordHash = await hashPassword(password);
		this.change(id, { passwordHash });
	}
	setLocked(id: string, locked: boolean): void {
		if (locked) this.checkAdminLeft(id);
		this.change(id, { locked });
		if (locked) this.signOutEverywhere(id);
	}
	remove(id: string): Account {
		const account = this.require(id);
		this.checkAdminLeft(id);
		this.commitAccounts(this.accounts.filter((entry) => entry.id !== id));
		this.signOutEverywhere(id);
		return account;
	}

	/** Unknown names cost the same time as wrong passwords. */
	async authenticate(name: string, password: string): Promise<Account | null> {
		const account = this.accounts.find((entry) => nameKey(entry.name) === nameKey(name));
		const ok = password.length <= MAX_PASSWORD && await verifyPassword(password, account?.passwordHash ?? await this.dummyHash);
		const current = account && this.get(account.id);
		// The password or the account can change while the hash is computed.
		return ok && current && !current.locked && current.passwordHash === account.passwordHash ? current : null;
	}

	/** Always a new cookie, so a planted one is never upgraded. */
	signIn(accountId: string, device: string, previousToken?: string): string {
		const previous = previousToken ? this.session(previousToken) : undefined;
		if (previousToken) this.sessions.delete(tokenHash(previousToken));
		const token = randomBytes(32).toString("base64url");
		const now = Date.now();
		this.sessions.set(tokenHash(token), {
			accounts: [...new Set([...(previous?.accounts ?? []), accountId])], active: accountId,
			createdAt: now, seenAt: now, device: device.slice(0, 200),
		});
		this.saveSessions();
		return token;
	}

	session(token: string): Session | undefined {
		const session = this.sessions.get(tokenHash(token));
		if (!session) return;
		const now = Date.now();
		if (now - session.seenAt > SESSION_TTL_MS) { this.sessions.delete(tokenHash(token)); return; }
		if (now - session.seenAt > TOUCH_MS) { session.seenAt = now; this.saveSessions(); }
		return session;
	}
	switchTo(token: string, accountId: string): boolean {
		const session = this.session(token);
		if (!session?.accounts.includes(accountId)) return false;
		session.active = accountId;
		this.saveSessions();
		return true;
	}
	/** Signs this device out of every account it holds. */
	signOut(token: string): void {
		if (this.sessions.delete(tokenHash(token))) this.saveSessions();
	}
	/** Ends one account on all devices; other accounts there stay signed in. */
	signOutEverywhere(accountId: string, exceptToken?: string): void {
		const keep = exceptToken && tokenHash(exceptToken);
		for (const [key, session] of this.sessions) {
			if (key === keep || !session.accounts.includes(accountId)) continue;
			session.accounts = session.accounts.filter((id) => id !== accountId);
			if (session.accounts.length === 0) this.sessions.delete(key);
			else if (session.active === accountId) session.active = session.accounts[0]!;
		}
		this.saveSessions();
	}
	devices(accountId: string): Session[] {
		return [...this.sessions.values()].filter((session) => session.accounts.includes(accountId)).sort((a, b) => b.seenAt - a.seenAt);
	}
}
