/** The gateway's own pages: plain HTML forms, no scripts. */
import type { Account, Session } from "./store.ts";
import { MIN_PASSWORD } from "./store.ts";

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const STYLE = `
:root{color-scheme:light dark;--line:color-mix(in srgb,CanvasText 18%,transparent);--soft:color-mix(in srgb,CanvasText 6%,transparent)}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;font:16px/1.45 system-ui;background:Canvas;color:CanvasText;padding:max(24px,env(safe-area-inset-top)) 16px max(24px,env(safe-area-inset-bottom))}
main{max-width:26rem;margin:0 auto}main.center{padding-top:12vh}
h1{font-size:1.5rem;margin:0 0 4px}h2{font-size:1.05rem;margin:32px 0 10px}
p{margin:0 0 16px;opacity:.75}
label{display:block;font-size:.875rem;margin:14px 0 4px}
input{width:100%;font:inherit;padding:11px 12px;border:1px solid var(--line);border-radius:10px;background:Field;color:FieldText}
button,.button{display:inline-block;font:inherit;min-height:44px;padding:10px 16px;border:1px solid var(--line);border-radius:10px;background:var(--soft);color:inherit;text-decoration:none;cursor:pointer}
.primary{background:CanvasText;color:Canvas;border-color:CanvasText}
.wide{width:100%;margin-top:20px;text-align:center}
.danger{color:#d5382f}
.note{border:1px solid var(--line);border-radius:10px;padding:11px 12px;opacity:1}
.note.error{border-color:#d5382f;color:#d5382f}
ul{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:12px}
li{padding:12px}li+li{border-top:1px solid var(--line)}
.row{display:flex;align-items:center;gap:10px}.row>span{flex:1;min-width:0;overflow-wrap:anywhere}.row form{margin:0}
small{opacity:.65;display:block}
summary{cursor:pointer;padding:10px 0;min-height:44px}
`;

export function page(title: string, body: string, { center = false, refresh = 0 }: { center?: boolean; refresh?: number } = {}): string {
	return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}<title>${escapeHtml(title)} · LearnHarness</title><link rel="apple-touch-icon" href="/apple-icon.png"><style>${STYLE}</style></head><body><main${center ? ' class="center"' : ""}>${body}</main></body></html>`;
}

const errorNote = (error: string) => error ? `<p class="note error" role="alert">${escapeHtml(error)}</p>` : "";
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
const newPassword = (label: string, id: string) => `<label for="${id}">${label}</label><input id="${id}" name="password" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>`;
const ownPassword = (id: string) => `<label for="${id}">Dein Passwort zur Bestätigung</label><input id="${id}" name="current" type="password" autocomplete="current-password" required>`;

export function loginPage({ error = "", name = "", next = "/", add = false }: { error?: string; name?: string; next?: string; add?: boolean }): string {
	return page("Anmelden", `<h1>${add ? "Weiteres Konto" : "LearnHarness"}</h1><p>${add ? "Melde ein zweites Konto an. Danach wechselst du ohne Passwort." : "Bitte anmelden."}</p>${errorNote(error)}
<form method="post" action="/auth/login">${hidden("next", next)}${add ? hidden("add", "1") : ""}
<label for="name">Name</label><input id="name" name="name" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${escapeHtml(name)}"${name ? "" : " autofocus"}>
<label for="password">Passwort</label><input id="password" name="password" type="password" autocomplete="current-password" required${name ? " autofocus" : ""}>
<button class="primary wide">Anmelden</button></form>${add ? '<a class="button wide" href="/auth/">Zurück</a>' : ""}`, { center: true });
}

export function setupPage({ error = "", name = "" }: { error?: string; name?: string } = {}): string {
	return page("Einrichten", `<h1>Erstes Konto</h1><p>Dieses Konto verwaltet später auch die anderen. Danach ist diese Seite gesperrt.</p>${errorNote(error)}
<form method="post" action="/auth/setup"><label for="name">Name</label><input id="name" name="name" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="32" required value="${escapeHtml(name)}">
${newPassword(`Passwort (mindestens ${MIN_PASSWORD} Zeichen)`, "password")}
<button class="primary wide">Konto anlegen</button></form>`, { center: true });
}

export function startingPage(): string {
	return page("Startet", "<h1>LearnHarness startet</h1><p>Das dauert ein paar Sekunden. Die Seite lädt von selbst neu.</p>", { center: true, refresh: 2 });
}

export function messagePage(title: string, text: string): string {
	return page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p><a class="button wide" href="/">Zu LearnHarness</a>`, { center: true });
}

const dateText = (time: number) => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(time);
function deviceName(agent: string): string {
	if (/iPhone/.test(agent)) return "iPhone";
	if (/iPad/.test(agent)) return "iPad";
	if (/Electron/.test(agent)) return "Mac-App";
	if (/Macintosh/.test(agent)) return "Mac";
	if (/Windows/.test(agent)) return "Windows";
	if (/Android/.test(agent)) return "Android";
	return "Gerät";
}

export function accountPage({ account, session, accounts, devices, error = "", done = "" }: {
	account: Account; session: Session; accounts: readonly Account[]; devices: Session[]; error?: string; done?: string;
}): string {
	const others = accounts.filter((entry) => entry.id !== account.id && session.accounts.includes(entry.id));
	const button = (action: string, id: string, label: string, css = "") => `<form method="post" action="${action}">${hidden("account", id)}<button${css && ` class="${css}"`}>${label}</button></form>`;
	const managed = accounts.map((entry) => `<li><div class="row"><span>${escapeHtml(entry.name)}<small>${entry.id === account.id ? "dieses Konto" : entry.locked ? "gesperrt" : "offen"}</small></span>${entry.id === account.id ? "" : button(entry.locked ? "/auth/accounts/unlock" : "/auth/accounts/lock", entry.id, entry.locked ? "Entsperren" : "Sperren")}</div>${entry.id === account.id ? "" : `
<details><summary>Neues Passwort setzen</summary><form method="post" action="/auth/accounts/reset">${hidden("account", entry.id)}${newPassword("Neues Passwort", `new-${entry.id}`)}${ownPassword(`reset-${entry.id}`)}<button class="wide">Passwort setzen</button></form></details>
<details><summary class="danger">Konto löschen</summary><form method="post" action="/auth/accounts/delete">${hidden("account", entry.id)}<p>Chats, Graph und hochgeladene Dateien dieses Kontos verschwinden. Der Server hebt sie noch 30 Tage auf.</p>${ownPassword(`delete-${entry.id}`)}<button class="danger wide">Endgültig löschen</button></form></details>`}</li>`).join("");
	return page("Konto", `<h1>${escapeHtml(account.name)}</h1><p>Angemeldet in LearnHarness</p>${errorNote(error)}${done ? `<p class="note" role="status">${escapeHtml(done)}</p>` : ""}
<a class="button primary wide" href="/">Zu LearnHarness</a>
<h2>Konto wechseln</h2>${others.length ? `<ul>${others.map((entry) => `<li><div class="row"><span>${escapeHtml(entry.name)}</span>${button("/auth/switch", entry.id, "Wechseln")}</div></li>`).join("")}</ul>` : ""}
<a class="button wide" href="/auth/login?add=1">Weiteres Konto anmelden</a>
${account.admin ? `<h2>Konten verwalten</h2><ul>${managed}</ul>
<details><summary>Neues Konto anlegen</summary><form method="post" action="/auth/accounts"><label for="new-name">Name</label><input id="new-name" name="name" autocomplete="off" autocapitalize="none" maxlength="32" required>${newPassword(`Passwort (mindestens ${MIN_PASSWORD} Zeichen)`, "new-password")}<button class="primary wide">Konto anlegen</button></form></details>` : ""}
<h2>Sicherheit</h2>
<details><summary>Passwort ändern</summary><form method="post" action="/auth/password"><input type="hidden" name="username" autocomplete="username" value="${escapeHtml(account.name)}"><label for="current">Bisheriges Passwort</label><input id="current" name="current" type="password" autocomplete="current-password" required>${newPassword("Neues Passwort", "change-password")}<button class="wide">Ändern und andere Geräte abmelden</button></form></details>
<details><summary>Angemeldete Geräte (${devices.length})</summary><ul>${devices.map((device) => `<li>${deviceName(device.device)}${device === session ? " (dieses)" : ""}<small>zuletzt ${escapeHtml(dateText(device.seenAt))}</small></li>`).join("")}</ul></details>
<form method="post" action="/auth/logout"><button class="wide">Dieses Gerät abmelden</button></form>
<form method="post" action="/auth/logout-all"><button class="wide">Alle Geräte abmelden</button></form>`);
}
