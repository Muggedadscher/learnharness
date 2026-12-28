"use client";

/** Settings > Account: who is signed in, and for an account that manages the
 *  others, those too. Only behind the sign-in gateway (components/account.ts). */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { accountRequest, rememberLook, type AccountOverview } from "@/components/account";
import { folderName, StudyFolderChooser } from "@/components/open-cloud";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsGroup, SettingsRow, SettingsSection } from "./controls.tsx";

const goTo = (path: string) => { rememberLook(); window.location.assign(path); };
const MIN_PASSWORD = 10; // gateway/store.ts
const timeText = (time: number) => new Date(time).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

type Field = { name: string; label: string; password?: "current" | "new" };
const NEW_PASSWORD: Field = { name: "password", label: `New password, at least ${MIN_PASSWORD} characters`, password: "new" };
const OWN_PASSWORD: Field = { name: "current", label: "Your own password", password: "current" };

/** A small form that unfolds below the row that asked for it. */
function InlineForm({ label, note, fields, action, destructive, username, busy, error, onCancel, onSubmit }: {
	label: string; note?: string; fields: Field[]; action: string; destructive?: boolean;
	/** Tells password managers which account a password belongs to. */
	username?: string;
	busy: boolean; error: string | null; onCancel: () => void; onSubmit: (values: Record<string, string>) => void;
}) {
	const first = useRef<HTMLInputElement>(null);
	useEffect(() => { first.current?.focus(); }, []);
	return <form aria-label={label} className="flex flex-col gap-3 rounded-md border border-border/60 bg-background p-3"
		onSubmit={(event) => { event.preventDefault(); if (!busy) onSubmit(Object.fromEntries([...new FormData(event.currentTarget)].map(([name, value]) => [name, String(value)]))); }}>
		{note && <p className="text-xs text-muted-foreground">{note}</p>}
		{username !== undefined && <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />}
		{fields.map((field, index) => <label key={field.name} className="flex flex-col gap-1.5 text-xs text-muted-foreground">
			{field.label}
			<Input ref={index === 0 ? first : undefined} name={field.name} required type={field.password ? "password" : "text"} className="font-prose text-foreground"
				{...(field.password ? { autoComplete: `${field.password}-password`, ...(field.password === "new" ? { minLength: MIN_PASSWORD } : {}) } : { maxLength: 32, autoComplete: "off", autoCapitalize: "none", spellCheck: false })} />
		</label>)}
		{error && <p role="alert" className="text-xs text-error">{error}</p>}
		<div className="flex justify-end gap-2">
			<Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
			<Button type="submit" size="sm" variant={destructive ? "destructive" : "outline"} disabled={busy}>{action}</Button>
		</div>
	</form>;
}

export function AccountSection({ leave = goTo }: { leave?: (path: string) => void }) {
	const [account, setAccount] = useState<AccountOverview>();
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [form, setForm] = useState<string | null>(null);
	const apply = (result: AccountOverview | { next: string }) => { if ("next" in result) leave(result.next); else setAccount(result); };
	const applyLatest = useRef(apply);
	useEffect(() => { applyLatest.current = apply; });
	useEffect(() => {
		let ended = false;
		accountRequest("account").then((result) => { if (!ended) applyLatest.current(result); }, (problem: Error) => { if (!ended) setError(problem.message); });
		return () => { ended = true; };
	}, []);

	async function change(path: string, values: Record<string, string> = {}) {
		setBusy(true);
		setError(null);
		try { apply(await accountRequest(path, values)); setForm(null); return true; }
		catch (problem) { setError((problem as Error).message); return false; }
		finally { setBusy(false); }
	}
	/** The sidebar and an open Files page learn of it by loading again. */
	async function changeFiles(path: string, values?: Record<string, string>) { if (await change(path, values)) leave("/files"); }
	const act = (label: string, onClick: () => void, name?: string) => <Button type="button" size="xs" variant="ghost" className="text-muted-foreground hover:text-foreground"
		aria-label={name ? `${label}: ${name}` : undefined} disabled={busy} onClick={onClick}>{label}</Button>;
	const toggle = (id: string) => () => { setError(null); setForm(form === id ? null : id); };
	const inline = (id: string, props: Omit<Parameters<typeof InlineForm>[0], "busy" | "error" | "onCancel">): ReactNode => form === id && <InlineForm {...props} busy={busy} error={error} onCancel={() => { setError(null); setForm(null); }} />;

	return <SettingsSection title="Account" testid="section-account">
		{error && (form === null || form === "folder") && <p role="alert" className="rounded-sm border border-error/40 px-3 py-2 text-xs text-error">{error}</p>}
		{!account ? !error && <p className="text-xs text-muted-foreground/70">Loading account…</p> : <div>
			<SettingsGroup label="On this device">
				<SettingsRow label={account.name} hint={account.admin ? "Signed in, manages the other accounts" : "Signed in"}>{act("Sign out", () => void change("logout"))}</SettingsRow>
				{account.signedIn.map((other) => <SettingsRow key={other.id} label={other.name}>{act("Switch", () => void change("switch", { account: other.id }), other.name)}</SettingsRow>)}
				<Button type="button" size="xs" variant="outline" className="self-start" onClick={() => leave("/auth/login?add=1")}>Sign in to another account</Button>
			</SettingsGroup>
			{account.openCloud && <SettingsGroup label="OpenCloud" testid="account-opencloud">
				{account.openCloud.user === null
					? <SettingsRow label="Your study files" hint="Sign in once, then choose a folder">{act("Connect", () => void change("opencloud/connect"))}</SettingsRow>
					: <SettingsRow label={folderName(account.openCloud.folder) ?? "No folder chosen yet"} hint={`Connected as ${account.openCloud.user}`}>
						<span className="flex shrink-0 gap-1">{act("Change folder", () => setForm("folder"))}{act("Disconnect", () => void changeFiles("opencloud/disconnect"))}</span>
					</SettingsRow>}
				{form === "folder" && <StudyFolderChooser folder={account.openCloud.folder} onClose={() => setForm(null)} onPick={(path) => void changeFiles("opencloud/folder", { path })} />}
			</SettingsGroup>}
			{account.admin && <SettingsGroup label="Other accounts" testid="account-management">
				{account.accounts.map((other) => <div key={other.id} className="flex flex-col gap-2">
					<SettingsRow label={other.name} hint={other.locked ? "Locked" : undefined}>
						<span className="flex shrink-0 gap-1">
							{act(other.locked ? "Unlock" : "Lock", () => void change(`accounts/${other.locked ? "unlock" : "lock"}`, { account: other.id }), other.name)}
							{act("Password", toggle(`reset ${other.id}`), other.name)}
							{act("Delete", toggle(`delete ${other.id}`), other.name)}
						</span>
					</SettingsRow>
					{inline(`reset ${other.id}`, { label: `New password for ${other.name}`, note: `${other.name} gets signed out on every device.`, fields: [NEW_PASSWORD, OWN_PASSWORD], action: "Set password", onSubmit: (values) => void change("accounts/reset", { ...values, account: other.id }) })}
					{inline(`delete ${other.id}`, { label: `Delete ${other.name}`, note: `The sessions, graph and uploads of ${other.name} disappear. The server keeps them for another 30 days.`, fields: [OWN_PASSWORD], action: "Delete account", destructive: true, onSubmit: (values) => void change("accounts/delete", { ...values, account: other.id }) })}
				</div>)}
				{inline("new", { label: "New account", note: "Each account has its own sessions, graph and settings.", fields: [{ name: "name", label: "Name" }, { ...NEW_PASSWORD, label: `Password, at least ${MIN_PASSWORD} characters` }], action: "Create account", onSubmit: (values) => void change("accounts", values) })
					|| <Button type="button" size="xs" variant="outline" className="self-start" disabled={busy} onClick={toggle("new")}>Add an account</Button>}
			</SettingsGroup>}
			<SettingsGroup label="Security">
				<SettingsRow label="Password">{act("Change…", toggle("password"))}</SettingsRow>
				{inline("password", { label: "Change password", note: "Other devices get signed out.", username: account.name, fields: [{ ...OWN_PASSWORD, label: "Current password" }, NEW_PASSWORD], action: "Change password", onSubmit: (values) => void change("password", values) })}
				{account.devices.map((device, index) => <SettingsRow key={index} label={device.name} hint={`Last used ${timeText(device.seenAt)}`}>{device.current && <span className="text-xs text-muted-foreground">This device</span>}</SettingsRow>)}
				<Button type="button" size="xs" variant="outline" className="self-start" disabled={busy} onClick={() => void change("logout-all")}>Sign out everywhere</Button>
			</SettingsGroup>
		</div>}
	</SettingsSection>;
}
