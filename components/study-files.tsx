"use client";

/**
 * The study folder in the browser: requests to /api/files, the folder list
 * that the Files page and both pickers share, and the pickers themselves.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRightIcon, FileIcon, FolderIcon, HardDriveIcon } from "lucide-react";
import { directoryReferencePath } from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { joinStudyPath, type StudyChange, type StudyEntry, type StudyFolder, type StudyStatus } from "@/lib/study-files";

const UNREACHABLE = "Could not reach the server.";

async function readJson<T>(response: Response): Promise<T> {
	const result = await response.json().catch(() => null) as (T & { error?: unknown }) | null;
	if (!response.ok || !result) throw new Error(typeof result?.error === "string" ? result.error : "Something went wrong. Please try again.");
	return result;
}

export async function studyRequest<T>(url: string, init?: RequestInit): Promise<T> {
	let response: Response;
	try { response = await fetch(url, { cache: "no-store", ...init }); }
	catch (error) { throw init?.signal?.aborted ? error : new Error(UNREACHABLE); }
	return readJson<T>(response);
}

export const changeStudyFolder = (change: StudyChange) => studyRequest<{ path: string }>("/api/files", {
	method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
});

export const studyContentUrl = (path: string, download = false) => `/api/files/content?${new URLSearchParams({ path, ...(download ? { download: "1" } : {}) })}`;

/** One file into one folder. XMLHttpRequest, because fetch reports no upload progress. */
export function uploadToStudyFolder(folder: string, file: File, onProgress: (share: number) => void, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const request = new XMLHttpRequest();
		const stop = () => request.abort();
		request.open("POST", `/api/files/content?${new URLSearchParams({ path: folder, name: file.name })}`);
		request.setRequestHeader("Content-Type", "application/octet-stream");
		request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
		request.onloadend = () => {
			signal.removeEventListener("abort", stop);
			if (request.status === 200) return resolve();
			let message = signal.aborted ? "Cancelled." : request.status ? "Upload failed. Please try again." : UNREACHABLE;
			try { message = (JSON.parse(request.responseText) as { error?: string }).error ?? message; } catch { /* not from this server */ }
			reject(new Error(message));
		};
		signal.addEventListener("abort", stop);
		request.send(file);
	});
}

/** Asked once per page load; a changed connection loads the page again. */
let status: Promise<StudyStatus | null> | undefined;
/** Null while asking, and when nobody answers. */
export function useStudyStatus(): StudyStatus | null {
	const [value, setValue] = useState<StudyStatus | null>(null);
	useEffect(() => {
		let ended = false;
		status ??= studyRequest<StudyStatus>("/api/files?status").catch(() => { status = undefined; return null; });
		void status.then((result) => { if (!ended) setValue(result); });
		return () => { ended = true; };
	}, []);
	return value;
}

export interface StudyPick { path: string; folder: boolean; /** As the agent reads it, or null. */ agentPath: string | null }
/** What the agent gets to read. A file it cannot reach is copied to the
 * account's uploads, one after another. */
export async function agentPaths(picks: readonly StudyPick[], onProgress: (message: string) => void = () => {}): Promise<string[]> {
	const paths: string[] = [], copies = picks.filter((pick) => pick.agentPath === null).length;
	for (const pick of picks) {
		if (pick.agentPath === null) {
			onProgress(copies === 1 ? "Attaching…" : `Attaching ${paths.length + 1} of ${picks.length}…`);
			paths.push((await studyRequest<{ path: string }>(`/api/files/attach?${new URLSearchParams({ path: pick.path })}`, { method: "POST" })).path);
		} else paths.push(pick.folder ? directoryReferencePath(pick.agentPath) : pick.agentPath);
	}
	return paths;
}

/** One folder's content, reloaded when the learner comes back to the page. */
export function useStudyFolder(path: string, { active = true, whole = false } = {}) {
	const [state, setState] = useState<{ path: string; folder?: StudyFolder; error?: string }>({ path });
	const latest = useRef(0);
	const reload = useCallback(async () => {
		const turn = ++latest.current;
		try {
			const folder = await studyRequest<StudyFolder>(`/api/files?${new URLSearchParams({ path, ...(whole ? { whole: "1" } : {}) })}`);
			if (turn === latest.current) setState({ path, folder });
		} catch (error) {
			if (turn === latest.current) setState((current) => ({ path, folder: current.path === path ? current.folder : undefined, error: (error as Error).message }));
		}
	}, [path, whole]);
	useEffect(() => {
		if (!active) return;
		const requests = latest;
		const visible = () => { if (document.visibilityState === "visible") void reload(); };
		void reload();
		document.addEventListener("visibilitychange", visible);
		return () => { requests.current++; document.removeEventListener("visibilitychange", visible); };
	}, [reload, active]);
	return { ...(state.path === path ? state : { path }), reload };
}

export function formatSize(bytes: number): string {
	let value = bytes, unit = 0;
	while (value >= 1000 && unit < 4) { value /= 1000; unit++; }
	return `${unit && value < 10 ? value.toFixed(1) : Math.round(value)} ${["B", "KB", "MB", "GB", "TB"][unit]}`;
}
export const formatDate = (iso: string | null) => iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";

export function StudyBreadcrumb({ path, onOpen }: { path: string; onOpen: (path: string) => void }) {
	const parts = path.split("/").filter(Boolean);
	const crumb = "min-w-0 max-w-48 truncate rounded px-1.5 py-1 hover:bg-accent hover:text-foreground";
	return <nav aria-label="Folder" className="flex min-w-0 flex-wrap items-center text-xs text-muted-foreground">
		<button type="button" aria-label="Study folder" title="Study folder" onClick={() => onOpen("")} className={crumb}><HardDriveIcon className="size-3.5" /></button>
		{parts.map((part, index) => <span key={index} className="flex min-w-0 items-center">
			<ChevronRightIcon className="size-3 shrink-0" aria-hidden />
			<button type="button" aria-current={index === parts.length - 1 ? "page" : undefined} onClick={() => onOpen(parts.slice(0, index + 1).join("/"))} className={crumb}>{part}</button>
		</span>)}
	</nav>;
}

/** The rows. A folder opens; what a file does is the caller's `renderFile`. */
export function StudyList({ path, entries, selected, onToggle, canToggle = () => true, onOpen, renderFile }: {
	path: string; entries: StudyEntry[]; onOpen: (path: string) => void;
	selected?: ReadonlySet<string>; onToggle?: (path: string) => void; canToggle?: (entry: StudyEntry) => boolean;
	renderFile?: (path: string, entry: StudyEntry, content: ReactNode, className: string) => ReactNode;
}) {
	return <ul data-testid="study-list" className="divide-y divide-border/60">
		{entries.map((entry) => {
			const full = joinStudyPath(path, entry.name);
			const Icon = entry.folder ? FolderIcon : FileIcon;
			const className = "flex min-w-0 flex-1 items-center gap-3 py-3 pr-3 text-left";
			const content = <>
				<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
				<span className="min-w-0 flex-1">
					<span className="block truncate text-sm">{entry.name}</span>
					<span className="block truncate text-xs text-muted-foreground">{entry.busy ? "Being checked…" : [formatSize(entry.size), formatDate(entry.modified)].filter(Boolean).join(" · ")}</span>
				</span>
			</>;
			return <li key={entry.name} className="flex items-center hover:bg-accent/40">
				{onToggle && canToggle(entry) && <label className="flex shrink-0 cursor-pointer items-center self-stretch pl-4 pr-3">
					<input type="checkbox" aria-label={`Select ${entry.name}`} checked={selected?.has(full) ?? false} onChange={() => onToggle(full)} className="size-4 accent-primary" />
				</label>}
				{!onToggle ? <span className="w-4 shrink-0" /> : !canToggle(entry) && <span className="w-11 shrink-0" />}
				{entry.folder ? <button type="button" onClick={() => onOpen(full)} className={className}>{content}<ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /></button>
					: renderFile ? renderFile(full, entry, content, className) : <span className={`${className} opacity-50`}>{content}</span>}
			</li>;
		})}
	</ul>;
}

/** The dialog of both pickers. `files` picks any number of files and folders;
 * `folder` picks the open folder as the target of a move. */
export function StudyPicker({ mode, title, confirm, start = "", blocked = [], whole, onPick, onClose }: {
	mode: "files" | "folder"; title: string; confirm: string; start?: string;
	/** Folders being moved: a folder cannot go into itself. */
	blocked?: readonly string[];
	/** The whole OpenCloud space, to choose the study folder in it. */
	whole?: boolean;
	/** Any number of files and folders (`files`) or the open folder (`folder`). */
	onPick: (picks: StudyPick[]) => void; onClose: () => void;
}) {
	const [path, setPath] = useState(start);
	const [picked, setPicked] = useState<ReadonlyMap<string, StudyPick>>(new Map());
	const copies = useStudyStatus()?.openCloud !== undefined;
	const { folder, error } = useStudyFolder(path, { whole });
	const entries = folder?.entries.filter((entry) => mode === "files" || (entry.folder && !blocked.includes(joinStudyPath(path, entry.name)))) ?? [];
	const mount = folder?.mount ?? null;
	const toggle = (full: string) => setPicked((current) => {
		const next = new Map(current);
		if (next.delete(full)) return next;
		const entry = entries.find((candidate) => joinStudyPath(path, candidate.name) === full);
		if (!entry || (!mount && (entry.folder || !copies))) return current;
		return next.set(full, { path: full, folder: entry.folder, agentPath: mount && joinStudyPath(mount, entry.name) });
	});
	const ready = mode === "files" ? picked.size > 0 : Boolean(folder);
	return <HostDialog open onClose={() => { onClose(); return "closed"; }} aria-label={title}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
		frame={<div data-testid="study-picker" onClick={(event) => event.stopPropagation()} className="flex h-[36rem] max-h-[calc(100dvh-2rem)] w-[34rem] max-w-[calc(100vw-1rem)] flex-col rounded-xl border bg-card shadow-xl" />}>
		<div className="flex flex-col gap-1 border-b px-4 pb-2 pt-4">
			<h2 className="text-sm font-semibold">{title}</h2>
			<StudyBreadcrumb path={path} onOpen={setPath} />
		</div>
		<div className="min-h-0 flex-1 overflow-y-auto">
			{error && <p role="alert" className="px-4 py-3 text-xs text-destructive">{error}</p>}
			{mode === "files" && folder && !mount && !copies && <p role="alert" className="px-4 py-3 text-xs text-destructive">The agent cannot read this folder: LH_FILES_MOUNT is not set on the server.</p>}
			{!folder && !error && <p role="status" className="px-4 py-3 text-xs text-muted-foreground">Loading…</p>}
			{folder && entries.length === 0 && <p className="px-4 py-3 text-xs text-muted-foreground">{mode === "files" ? "This folder is empty." : "No folders in here."}</p>}
			<StudyList path={path} entries={entries} onOpen={setPath} selected={new Set(picked.keys())} onToggle={mode === "files" ? toggle : undefined} canToggle={(entry) => mount !== null || !entry.folder}
				renderFile={(full, _entry, content, className) => <button type="button" onClick={() => toggle(full)} className={className}>{content}</button>} />
		</div>
		<div className="flex justify-end gap-2 border-t p-3">
			<Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
			<Button size="sm" data-testid="study-picker-confirm" disabled={!ready} onClick={() => onPick(mode === "files" ? [...picked.values()] : [{ path, folder: true, agentPath: mount }])}>{mode === "files" && picked.size > 1 ? `${confirm} (${picked.size})` : confirm}</Button>
		</div>
	</HostDialog>;
}

const DRAFT_KEY = "lh:draft-files";
/** Files chosen on the Files page wait here for the next new-session draft. */
export function leaveDraftFiles(paths: string[]) { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(paths)); }
export function takeDraftFiles(): string[] {
	try {
		const value = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "[]") as unknown;
		sessionStorage.removeItem(DRAFT_KEY);
		return Array.isArray(value) ? value.filter((path): path is string => typeof path === "string") : [];
	} catch { return []; }
}
