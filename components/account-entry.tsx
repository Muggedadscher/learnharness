"use client";

/**
 * Behind the sign-in gateway (gateway/server.ts) the sidebar shows which
 * account is open and links to its page. Everywhere else nobody answers
 * /auth/me and nothing shows.
 */
import { useEffect, useRef, useState } from "react";
import { CircleUserRoundIcon } from "lucide-react";

interface Account { id: string; name: string }

async function readAccount(): Promise<Account | null> {
	try {
		const response = await fetch("/auth/me", { cache: "no-store" });
		if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
		const value = await response.json() as Partial<Account> | null;
		return typeof value?.id === "string" && typeof value.name === "string" ? { id: value.id, name: value.name } : null;
	} catch { return null; }
}

const openHome = () => window.location.assign("/");

/** A page of another account must not stay open: `leave` goes home. */
export function AccountEntry({ leave = openHome }: { leave?: () => void }) {
	const [account, setAccount] = useState<Account | null>(null);
	const shown = useRef<string | null>(null);
	useEffect(() => {
		if (navigator.userAgent.includes("Electron") && window.lh?.getPathForFile) return; // its own server
		let ended = false;
		const check = async () => {
			const next = await readAccount();
			// Signed out or unreachable: the notification channel says so.
			if (ended || !next) return;
			if (shown.current !== null && shown.current !== next.id) { leave(); return; }
			shown.current = next.id;
			setAccount(next);
		};
		// Another tab of this browser can switch the account behind this one.
		const visible = () => { if (document.visibilityState === "visible" && shown.current !== null) void check(); };
		void check();
		document.addEventListener("visibilitychange", visible);
		return () => { ended = true; document.removeEventListener("visibilitychange", visible); };
	}, [leave]);
	if (!account) return null;
	return (
		<a href="/auth/" data-testid="account-entry" title="Account"
			className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
			<CircleUserRoundIcon className="size-3 shrink-0" />
			<span className="truncate">{account.name}</span>
		</a>
	);
}
