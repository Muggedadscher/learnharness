/**
 * One LearnHarness per account. Each runs as its own Linux user (a systemd
 * template with DynamicUser), so one account's agent or plugins can never read
 * another account's data. The gateway has no root rights: it writes the
 * instance's environment file and asks systemd for exactly these units.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { writeFileAtomic, type Account } from "./store.ts";

export interface Instances {
	/** Also applies changed settings to a running one. */
	start(account: Account): Promise<void>;
	stop(account: Account): Promise<void>;
	/** Stops it and sets its data aside; a root-owned unit deletes that later. */
	remove(account: Account): Promise<void>;
}

const run = promisify(execFile);
const systemctl = (...args: string[]) => run("systemctl", ["--no-ask-password", ...args], { timeout: 60_000 });

/** One value of a systemd environment file: spaces and special characters stay. */
function quoted(value: string): string {
	if (/[\x00-\x1f\x7f]/.test(value)) throw new Error("LH_FILES_MOUNT is not a path");
	return `"${value.replace(/["\\$`]/g, "\\$&")}"`;
}

export class SystemdInstances implements Instances {
	private directory: string;
	private hosts: string;
	private mount: (account: string) => string | undefined;
	/** `mount`: where an account's agent reads its study folder. */
	constructor(directory: string, hosts: string, mount: (account: string) => string | undefined) {
		this.directory = directory;
		this.hosts = hosts;
		this.mount = mount;
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	}
	private environment(account: Account) { return path.join(this.directory, `${account.id}.env`); }

	async start(account: Account): Promise<void> {
		const file = this.environment(account);
		const mount = this.mount(account.id);
		const settings = `PORT=${account.port}\nLH_GATEWAY_SECRET=${account.secret}\nLH_ALLOWED_HOSTS=${this.hosts}\n${mount ? `LH_FILES_MOUNT=${quoted(mount)}\n` : ""}`;
		const changed = !fs.existsSync(file) || fs.readFileSync(file, "utf8") !== settings;
		if (changed) writeFileAtomic(file, settings);
		// A running instance reads its settings only when it starts.
		await systemctl(changed ? "restart" : "start", `learnharness@${account.id}.service`);
	}
	async stop(account: Account): Promise<void> {
		await systemctl("stop", `learnharness@${account.id}.service`);
	}
	async remove(account: Account): Promise<void> {
		await this.stop(account);
		await systemctl("start", `learnharness-remove@${account.id}.service`);
		fs.rmSync(this.environment(account), { force: true });
	}
}
