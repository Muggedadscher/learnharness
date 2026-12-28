import { isIPv4, isIPv6 } from "node:net";
import type { IncomingMessage } from "node:http";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_KEYS = 5_000;

const plainAddress = (address: string) => address.replace(/^::ffff:(?=\d+\.)/i, "");

/** The address of the person signing in. A client can send any
 * X-Forwarded-For it likes; a proxy only appends to it. So the header counts
 * only when a trusted proxy is connected, and then only its last entry. */
export function clientAddress(request: IncomingMessage, trustedProxies: ReadonlySet<string>): string {
	const peer = plainAddress(request.socket.remoteAddress ?? "");
	if (!trustedProxies.has(peer)) return peer;
	const last = [request.headers["x-forwarded-for"] ?? ""].flat().join(",").split(",").at(-1)!.trim();
	return isIPv4(plainAddress(last)) || isIPv6(last) ? plainAddress(last) : peer;
}

/** One IPv6 household owns a whole /64. */
function bucket(address: string): string {
	if (!isIPv6(address)) return address;
	const [head = "", tail] = address.split("::");
	const start = head ? head.split(":") : [];
	const end = tail ? tail.split(":") : [];
	const zeros = tail === undefined ? [] : Array<string>(Math.max(0, 8 - start.length - end.length)).fill("0");
	return [...start, ...zeros, ...end].slice(0, 4).map((part) => Number.parseInt(part, 16).toString(16)).join(":");
}

/** Failed sign-ins per address. A failure is booked before the slow password
 * check and returned on success, so parallel guesses cannot slip through. */
export class LoginLimiter {
	private failures = new Map<string, number[]>();
	private now: () => number;
	constructor(now: () => number = Date.now) { this.now = now; }

	/** Seconds to wait, or 0 with one attempt booked. */
	take(address: string): number {
		const key = bucket(address), now = this.now();
		const recent = (this.failures.get(key) ?? []).filter((time) => now - time < WINDOW_MS);
		if (recent.length >= MAX_FAILURES) return Math.ceil((recent[0]! + WINDOW_MS - now) / 1000);
		recent.push(now);
		this.failures.delete(key);
		this.failures.set(key, recent);
		if (this.failures.size > MAX_KEYS) this.failures.delete(this.failures.keys().next().value!);
		return 0;
	}
	succeed(address: string): void { this.failures.delete(bucket(address)); }
}
