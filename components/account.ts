"use client";

/**
 * The account behind the sign-in gateway (gateway/server.ts), shared by the
 * sidebar and Settings > Account. Everywhere else nobody answers /auth/me and
 * both stay away.
 */
import { useSyncExternalStore } from "react";
import type { OpenCloudState } from "@/lib/study-files";

export interface Account { id: string; name: string }
export interface AccountOverview extends Account {
	/** Creates, locks and deletes the others. */
	admin: boolean;
	/** Other accounts signed in on this device; switching needs no password. */
	signedIn: Account[];
	accounts: (Account & { locked: boolean })[];
	devices: { name: string; seenAt: number; current: boolean }[];
	openCloud: OpenCloudState | null;
}

let current: Account | null = null;
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };
export const useAccount = () => useSyncExternalStore(subscribe, () => current, () => null);
export function showAccount(account: Account | null): void {
	if (account?.id === current?.id && account?.name === current?.name) return;
	current = account;
	for (const notify of listeners) notify();
}

export async function readAccount(): Promise<Account | null> {
	try {
		const response = await fetch("/auth/me", { cache: "no-store" });
		if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
		const value = await response.json() as Partial<Account> | null;
		return typeof value?.id === "string" && typeof value.name === "string" ? { id: value.id, name: value.name } : null;
	} catch { return null; }
}

/** With `form`, a change; both answer with the overview or with where to go. */
export async function accountRequest(path: string, form?: Record<string, string>): Promise<AccountOverview | { next: string }> {
	let response: Response;
	try { response = await fetch(`/auth/${path}`, { cache: "no-store", ...(form ? { method: "POST", body: new URLSearchParams(form) } : {}) }); }
	catch { throw new Error("Could not reach the server."); }
	if (response.status === 401) return { next: "/auth/login" };
	const result = await response.json().catch(() => null) as (AccountOverview & { error?: unknown }) | null;
	if (!response.ok || !result) throw new Error(typeof result?.error === "string" ? result.error : "Something went wrong. Please try again.");
	return result;
}

/** The sign-in page has no access to the theme, so the browser remembers the
 * colours for it. The order is that of LOOK in gateway/pages.ts. */
export function rememberLook(doc: Document = document): void {
	const style = doc.defaultView!.getComputedStyle(doc.documentElement);
	const colors = ["--background", "--foreground", "--card", "--muted-foreground", "--border", "--lh-error"]
		.map((name) => /^#[0-9a-f]{6}$/i.exec(style.getPropertyValue(name).trim())?.[0].slice(1).toLowerCase());
	if (colors.includes(undefined)) return;
	const mode = doc.documentElement.classList.contains("light") ? "light" : "dark";
	doc.cookie = `lh_look=${[mode, ...colors].join(".")}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
