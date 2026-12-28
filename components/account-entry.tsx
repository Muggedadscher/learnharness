"use client";

/** The open account at the foot of the sidebar; opens Settings > Account. */
import { useEffect, useRef } from "react";
import { CircleUserRoundIcon } from "lucide-react";
import { readAccount, rememberLook, showAccount, useAccount } from "@/components/account";

const openHome = () => window.location.assign("/");

/** A page of another account must not stay open: `leave` goes home. */
export function AccountEntry({ onOpen, leave = openHome }: { onOpen: () => void; leave?: () => void }) {
	const account = useAccount();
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
			showAccount(next);
			rememberLook();
		};
		// Another tab of this browser can switch the account behind this one.
		const visible = () => {
			if (shown.current === null) return;
			if (document.visibilityState === "visible") void check(); else rememberLook();
		};
		void check();
		document.addEventListener("visibilitychange", visible);
		return () => { ended = true; document.removeEventListener("visibilitychange", visible); showAccount(null); };
	}, [leave]);
	if (!account) return null;
	return (
		<button type="button" onClick={onOpen} data-testid="account-entry" title="Account"
			className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
			<CircleUserRoundIcon className="size-3 shrink-0" />
			<span className="truncate">{account.name}</span>
		</button>
	);
}
