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
	start(account: Account): Promise<void>;
	stop(account: Account): Promise<void>;
	/** Stops it and sets its data aside; a root-owned unit deletes that later. */
	remove(account: Account): Promise<void>;
}

const run = promisify(execFile);
const systemctl = (...args: string[]) => run("systemctl", ["--no-ask-password", ...args], { timeout: 60_000 });

export class SystemdInstances implements Instances {
	private directory: string;
	private hosts: string;
	constructor(directory: string, hosts: string) {
		this.directory = directory;
		this.hosts = hosts;
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	}
	private environment(account: Account) { return path.join(this.directory, `${account.id}.env`); }

	async start(account: Account): Promise<void> {
		writeFileAtomic(this.environment(account), `PORT=${account.port}\nLH_GATEWAY_SECRET=${account.secret}\nLH_ALLOWED_HOSTS=${this.hosts}\n`);
		await systemctl("start", `learnharness@${account.id}.service`);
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
