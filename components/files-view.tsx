"use client";

/**
 * The Files page: the study folder in OpenCloud (src/server/files.ts). Only
 * the learner changes anything here; the agent reads the same files. Deleted
 * items stay in OpenCloud's trash and come back from "Trash".
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DownloadIcon, FileIcon, FolderIcon, FolderInputIcon, FolderPlusIcon, MessageSquarePlusIcon, PencilIcon, RotateCcwIcon, Trash2Icon, UploadIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { FilesSetup } from "@/components/open-cloud";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	agentPaths, changeStudyFolder, formatDate, formatSize, leaveDraftFiles, StudyBreadcrumb, studyContentUrl, StudyList, StudyPicker, studyRequest, uploadToStudyFolder, useStudyFolder, useStudyStatus,
} from "@/components/study-files";
import { joinStudyPath, studyName, studyNameProblem, studyParent, type StudyTrashItem } from "@/lib/study-files";

const pageUrl = (path: string) => path ? `/files?${new URLSearchParams({ path })}` : "/files";

/** One text field: a new folder or a new name. */
function NameDialog({ title, initial, confirm, onSubmit, onClose }: { title: string; initial: string; confirm: string; onSubmit: (name: string) => Promise<void>; onClose: () => void }) {
	const [name, setName] = useState(initial), [busy, setBusy] = useState(false), [failure, setFailure] = useState("");
	const input = useRef<HTMLInputElement>(null);
	const touched = useRef(false);
	/** Rename: the extension stays unless the learner reaches for it. */
	const selectStem = (field: HTMLInputElement) => {
		if (touched.current) return;
		touched.current = true;
		const dot = initial.lastIndexOf(".");
		field.setSelectionRange(0, dot > 0 ? dot : initial.length);
	};
	const submit = async () => {
		const problem = studyNameProblem(name.trim());
		if (problem) { setFailure(problem); return; }
		setBusy(true); setFailure("");
		try { await onSubmit(name.trim()); onClose(); }
		catch (error) { setFailure((error as Error).message); setBusy(false); }
	};
	return <HostDialog open initialFocusRef={input} aria-label={title} onClose={() => { if (busy) return "blocked"; onClose(); return "closed"; }}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
		frame={<div onClick={(event) => event.stopPropagation()} className="w-[26rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl" />}>
		<form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
			<h2 className="text-sm font-semibold">{title}</h2>
			<Input ref={input} aria-label="Name" value={name} onFocus={(event) => selectStem(event.currentTarget)} onChange={(event) => setName(event.target.value)} autoComplete="off" className="mt-3" />
			{failure && <p role="alert" className="mt-2 text-xs text-destructive">{failure}</p>}
			<div className="mt-4 flex justify-end gap-2">
				<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
				<Button type="submit" size="sm" disabled={busy}>{confirm}</Button>
			</div>
		</form>
	</HostDialog>;
}

function DeleteDialog({ paths, onDelete, onClose }: { paths: string[]; onDelete: () => void; onClose: () => void }) {
	const names = paths.map(studyName);
	return <HostDialog open aria-label="Delete" onClose={() => { onClose(); return "closed"; }}
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
		frame={<div onClick={(event) => event.stopPropagation()} className="w-[26rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl" />}>
		<h2 className="text-sm font-semibold">{names.length === 1 ? "Delete this item?" : `Delete ${names.length} items?`}</h2>
		<p className="mt-2 text-sm wrap-anywhere">{names.slice(0, 5).join(", ")}{names.length > 5 ? ` and ${names.length - 5} more` : ""}</p>
		<p className="mt-2 text-xs text-muted-foreground">Deleted on all your devices. Until the trash is emptied, you can restore from there.</p>
		<div className="mt-4 flex justify-end gap-2">
			<Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
			<Button variant="destructive" size="sm" data-testid="study-delete-confirm" onClick={onDelete}>Delete</Button>
		</div>
	</HostDialog>;
}

function TrashList({ onRestored }: { onRestored: (path: string) => void }) {
	const [items, setItems] = useState<StudyTrashItem[] | null>(null), [failure, setFailure] = useState(""), [busy, setBusy] = useState<string | null>(null);
	const load = () => studyRequest<{ items: StudyTrashItem[] }>("/api/files/trash").then((result) => { setItems(result.items); }, (error: Error) => setFailure(error.message));
	useEffect(() => { void load(); }, []);
	const restore = async (key: string) => {
		setBusy(key); setFailure("");
		try { onRestored((await changeStudyFolder({ action: "restore", key })).path); }
		catch (error) { setFailure((error as Error).message); }
		await load();
		setBusy(null);
	};
	return <>
		{failure && <p role="alert" className="px-4 py-3 text-xs text-destructive">{failure}</p>}
		{!items && !failure && <p role="status" className="px-4 py-3 text-xs text-muted-foreground">Loading…</p>}
		{items?.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">Nothing from the study folder is in the trash.</p>}
		<ul data-testid="study-trash" className="divide-y divide-border/60">
			{items?.map((item) => <li key={item.key} className="flex items-center gap-3 px-4 py-3">
				{item.folder ? <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
				<span className="min-w-0 flex-1">
					<span className="block truncate text-sm">{item.name}</span>
					<span className="block truncate text-xs text-muted-foreground">{[item.from || "Study folder", item.size === null ? "" : formatSize(item.size), item.deleted && `deleted ${formatDate(item.deleted)}`].filter(Boolean).join(" · ")}</span>
				</span>
				<Button variant="outline" size="sm" disabled={busy !== null} aria-label={`Restore ${item.name}`} onClick={() => void restore(item.key)}><RotateCcwIcon />Restore</Button>
			</li>)}
		</ul>
	</>;
}

interface Uploads { name: string; index: number; count: number; share: number }

export function FilesView({ path, trash }: { path: string; trash: boolean }) {
	const status = useStudyStatus();
	return status?.openCloud && !status.configured ? <FilesSetup state={status.openCloud} /> : <StudyFiles path={path} trash={trash} asking={status === null} copies={status?.openCloud !== undefined} />;
}

/** `copies`: the agent gets a copy of a file that it cannot reach. */
function StudyFiles({ path, trash, asking, copies }: { path: string; trash: boolean; asking: boolean; copies: boolean }) {
	const router = useRouter();
	const { folder, error, reload } = useStudyFolder(path, { active: !trash && !asking });
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [dialog, setDialog] = useState<"folder" | "rename" | "move" | "delete" | null>(null);
	const [notice, setNotice] = useState<{ text: string; failed?: boolean } | null>(null);
	const [busy, setBusy] = useState(false);
	const [uploads, setUploads] = useState<Uploads | null>(null);
	const [dragging, setDragging] = useState(false);
	const cancel = useRef<AbortController | null>(null);
	const picker = useRef<HTMLInputElement>(null);
	const open = (next: string) => router.push(pageUrl(next));

	// Another folder is another selection.
	const [shown, setShown] = useState(path);
	if (shown !== path) { setShown(path); setSelected(new Set()); setDialog(null); setNotice(null); }
	const chosen = [...selected].filter((full) => folder?.entries.some((entry) => joinStudyPath(path, entry.name) === full));
	const entryOf = (full: string) => folder?.entries.find((entry) => joinStudyPath(path, entry.name) === full);
	const single = chosen.length === 1 ? chosen[0]! : null;
	const toggle = (full: string) => setSelected((current) => {
		const next = new Set(current);
		if (!next.delete(full)) next.add(full);
		return next;
	});

	/** One after another; what failed stays selected. */
	const each = async (paths: string[], work: (path: string) => Promise<unknown>, done: string) => {
		setDialog(null); setBusy(true); setNotice(null);
		const failed: string[] = [];
		let reason = "";
		for (const item of paths) {
			try { await work(item); }
			catch (cause) { failed.push(item); reason ||= `${studyName(item)}: ${(cause as Error).message}`; }
		}
		await reload();
		setSelected(new Set(failed)); setBusy(false);
		setNotice(reason ? { text: failed.length > 1 ? `${reason} (${failed.length} failed)` : reason, failed: true } : { text: done });
	};

	const upload = async (files: File[]) => {
		if (!files.length || cancel.current) return;
		const control = cancel.current = new AbortController();
		setNotice(null);
		let failure = "", failures = 0;
		for (const [index, file] of files.entries()) {
			if (control.signal.aborted) break;
			const show = (share: number) => setUploads({ name: file.name, index: index + 1, count: files.length, share });
			show(0);
			try { await uploadToStudyFolder(path, file, show, control.signal); }
			catch (cause) { if (!control.signal.aborted) { failures++; failure ||= `${file.name}: ${(cause as Error).message}`; } }
		}
		cancel.current = null;
		setUploads(null);
		setNotice(failure ? { text: failures > 1 ? `${failure} (${failures} failed)` : failure, failed: true } : control.signal.aborted ? { text: "Upload cancelled." } : null);
		await reload();
	};
	useEffect(() => () => cancel.current?.abort(), []);

	const mount = folder?.mount ?? null;
	const learnable = mount !== null || (copies && chosen.every((full) => !entryOf(full)?.folder));
	const startSession = async () => {
		setBusy(true);
		try {
			leaveDraftFiles(await agentPaths(chosen.map((full) => ({ path: full, folder: entryOf(full)?.folder === true, agentPath: mount && joinStudyPath(mount, studyName(full)) })), (text) => setNotice({ text })));
			router.push("/chat/new");
		} catch (cause) { setNotice({ text: (cause as Error).message, failed: true }); setBusy(false); }
	};

	const hasFiles = (event: React.DragEvent) => !trash && Array.from(event.dataTransfer.types).includes("Files");
	return <div data-page-frame="" data-testid="files-page" className="relative flex h-dvh min-w-0 flex-col"
		// Dropped files belong into the open folder, not into a chat draft.
		onDragEnter={(event) => { if (hasFiles(event)) { event.preventDefault(); event.stopPropagation(); setDragging(true); } }}
		onDragOver={(event) => { if (hasFiles(event)) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "copy"; } }}
		onDragLeave={(event) => { event.stopPropagation(); if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false); }}
		onDrop={(event) => {
			if (!hasFiles(event)) return;
			event.preventDefault(); event.stopPropagation(); setDragging(false);
			const items = Array.from(event.dataTransfer.items).filter((item) => item.kind === "file");
			const files = Array.from(event.dataTransfer.files).filter((_file, index) => items[index]?.webkitGetAsEntry?.()?.isDirectory !== true);
			if (files.length < items.length) setNotice({ text: "Folders can't be uploaded. Drop files instead.", failed: true });
			void upload(files);
		}}>
		<TopBar>
			<h1 className="min-w-0 truncate font-title text-3xl tracking-tight">{trash ? "Trash" : "Files"}</h1>
			<div className="min-w-0 flex-1" aria-hidden="true" />
			{trash ? <Button variant="ghost" size="sm" onClick={() => router.push("/files")}><FolderIcon />Files</Button> : <>
				<Button variant="ghost" size="icon" aria-label="Trash" title="Trash" onClick={() => router.push("/files?trash=1")}><Trash2Icon /></Button>
				<Button variant="ghost" size="icon" aria-label="New folder" title="New folder" disabled={!folder} onClick={() => setDialog("folder")}><FolderPlusIcon /></Button>
				<Button variant="ghost" size="icon" aria-label="Upload" title="Upload" disabled={!folder || uploads !== null} onClick={() => picker.current?.click()}><UploadIcon /></Button>
				<input ref={picker} type="file" multiple hidden data-testid="study-upload" onChange={(event) => { void upload(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ""; }} />
			</>}
		</TopBar>
		{!trash && <div className="border-b px-3 py-1"><StudyBreadcrumb path={path} onOpen={open} /></div>}
		{notice && <div role={notice.failed ? "alert" : "status"} className={`flex items-center gap-2 border-b px-4 py-2 text-xs ${notice.failed ? "text-destructive" : "text-muted-foreground"}`}>
			<span className="min-w-0 flex-1 wrap-anywhere">{notice.text}</span>
			<button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="shrink-0 rounded p-1 hover:bg-accent"><XIcon className="size-3" /></button>
		</div>}
		{uploads && <div role="status" className="flex items-center gap-3 border-b px-4 py-2 text-xs text-muted-foreground">
			<span className="min-w-0 flex-1 truncate">{uploads.count > 1 ? `${uploads.index} of ${uploads.count}: ` : ""}{uploads.name}</span>
			<span className="tabular-nums">{Math.round(uploads.share * 100)} %</span>
			<Button variant="ghost" size="xs" onClick={() => cancel.current?.abort()}>Cancel</Button>
		</div>}
		<div className="min-h-0 flex-1 overflow-y-auto">
			{trash ? <TrashList onRestored={(restored) => setNotice({ text: `Restored to ${studyParent(restored) || "the study folder"} as ${studyName(restored)}.` })} /> : <>
				{error && <p role="alert" className="px-4 py-3 text-xs text-destructive">{error}</p>}
				{!folder && !error && <p role="status" className="px-4 py-3 text-xs text-muted-foreground">Loading…</p>}
				{folder?.entries.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">This folder is empty.</p>}
				{folder && <StudyList path={path} entries={folder.entries} selected={selected} onToggle={toggle} onOpen={open}
					renderFile={(full, _entry, content, className) => <a href={studyContentUrl(full)} target="_blank" rel="noopener" className={className}>{content}</a>} />}
			</>}
		</div>
		{!trash && chosen.length > 0 && <div data-testid="study-actions" className="flex flex-wrap items-center gap-1 border-t bg-card px-3 py-2">
			<span className="mr-auto px-1 text-xs text-muted-foreground">{chosen.length} selected</span>
			{learnable && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void startSession()}><MessageSquarePlusIcon />Learn</Button>}
			{single && !entryOf(single)?.folder && <Button variant="ghost" size="sm" asChild><a href={studyContentUrl(single, true)} download><DownloadIcon />Download</a></Button>}
			{single && <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDialog("rename")}><PencilIcon />Rename</Button>}
			<Button variant="ghost" size="sm" disabled={busy} onClick={() => setDialog("move")}><FolderInputIcon />Move</Button>
			<Button variant="ghost" size="sm" disabled={busy} className="text-destructive" onClick={() => setDialog("delete")}><Trash2Icon />Delete</Button>
		</div>}
		{dialog === "folder" && <NameDialog title="New folder" initial="" confirm="Create" onClose={() => setDialog(null)}
			onSubmit={async (name) => { await changeStudyFolder({ action: "create-folder", path, name }); await reload(); }} />}
		{dialog === "rename" && single && <NameDialog title="Rename" initial={studyName(single)} confirm="Rename" onClose={() => setDialog(null)}
			onSubmit={async (name) => { await changeStudyFolder({ action: "rename", path: single, name }); setSelected(new Set()); await reload(); }} />}
		{dialog === "move" && <StudyPicker mode="folder" title={`Move ${chosen.length === 1 ? studyName(chosen[0]!) : `${chosen.length} items`} to`} confirm="Move here" start={path} blocked={chosen} onClose={() => setDialog(null)}
			onPick={([to]) => void each(chosen, (item) => changeStudyFolder({ action: "move", path: item, to: to!.path }), `Moved to ${to!.path ? studyName(to!.path) : "the study folder"}.`)} />}
		{dialog === "delete" && <DeleteDialog paths={chosen} onClose={() => setDialog(null)}
			onDelete={() => void each(chosen, (item) => changeStudyFolder({ action: "delete", path: item }), "Moved to the trash.")} />}
		{dragging && <div className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/85 font-ui text-sm">Drop to upload into this folder</div>}
	</div>;
}
