"use client";

/** Connecting an account's own OpenCloud and choosing its study folder: on the
 *  Files page until both are done, afterwards in Settings > Account. */
import { useState } from "react";
import { accountRequest } from "@/components/account";
import { StudyPicker } from "@/components/study-files";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import type { OpenCloudState } from "@/lib/study-files";

export const folderName = (folder: string | null) => folder === "/" ? "Everything" : folder;

/** The first folder is chosen from the top; a change starts at the current one. */
export function StudyFolderChooser({ folder, onPick, onClose }: { folder: string | null; onPick: (path: string) => void; onClose: () => void }) {
	return <StudyPicker mode="folder" whole title="Choose your study folder" confirm="Use this folder" start={folder && folder !== "/" ? folder : ""} onClose={onClose} onPick={([pick]) => onPick(pick!.path)} />;
}

export function FilesSetup({ state, leave = (path) => window.location.assign(path) }: { state: OpenCloudState; leave?: (path: string) => void }) {
	const [busy, setBusy] = useState(false), [choosing, setChoosing] = useState(state.user !== null), [error, setError] = useState<string | null>(null);
	const send = async (path: string, form: Record<string, string>, next?: string) => {
		setBusy(true); setError(null); setChoosing(false);
		try {
			const result = await accountRequest(path, form);
			leave("next" in result ? result.next : next!);
		} catch (problem) { setError((problem as Error).message); setBusy(false); }
	};
	const connected = state.user !== null;
	return <div data-page-frame="" data-testid="files-setup" className="flex h-dvh min-w-0 flex-col">
		<TopBar><h1 className="min-w-0 truncate font-title text-3xl tracking-tight">Files</h1><div className="min-w-0 flex-1" aria-hidden="true" /></TopBar>
		<div className="m-auto flex w-full max-w-sm flex-col items-center gap-3 p-6 text-center">
			<h2 className="text-sm font-semibold">{connected ? "Choose your study folder" : "Connect your OpenCloud"}</h2>
			<p className="text-sm text-muted-foreground">{connected ? "Files shows this folder of your OpenCloud. You can change it later under Settings > Account." : "You sign in at OpenCloud, then choose the folder with your study files. Only this account uses the connection."}</p>
			{error && <p role="alert" className="text-xs text-error">{error}</p>}
			<Button size="sm" disabled={busy} onClick={() => { if (connected) setChoosing(true); else void send("opencloud/connect", {}); }}>{connected ? "Choose folder" : "Connect OpenCloud"}</Button>
		</div>
		{choosing && <StudyFolderChooser folder={state.folder} onClose={() => setChoosing(false)} onPick={(path) => void send("opencloud/folder", { path }, "/files")} />}
	</div>;
}
