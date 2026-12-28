/** The pages in front of LearnHarness: plain HTML forms, no scripts, in the
 * app's own look (app/globals.css). Everything behind the sign-in lives in
 * the app's settings (components/settings/account-section.tsx). */
import { MIN_PASSWORD } from "./store.ts";

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The app leaves its current colours in this cookie (components/account.ts),
 * so signing in looks like the theme that was last used on the device. */
export const LOOK_COOKIE = "lh_look";
const LOOK = ["background", "foreground", "card", "muted", "border", "error"] as const;
const DEFAULT_LOOK = "dark.141414.e6e6e6.1c1c1c.8d8d8d.434343.ef4444";
export function lookStyle(value = ""): string {
	const [mode, ...colors] = (/^(dark|light)(\.[0-9a-f]{6}){6}$/.test(value) ? value : DEFAULT_LOOK).split(".");
	return `:root{color-scheme:${mode};${LOOK.map((name, index) => `--${name}:#${colors[index]}`).join(";")}}`;
}

const STYLE = `
@font-face{font-family:title;src:url(/auth/fonts/title) format("truetype");font-weight:700;font-display:swap}
@font-face{font-family:ui;src:url(/auth/fonts/ui) format("woff2");font-weight:100 800;font-display:swap}
@font-face{font-family:prose;src:url(/auth/fonts/prose) format("woff2");font-weight:200 900;font-display:swap}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:var(--background);color:var(--foreground);font:16px/1.5 prose,system-ui,sans-serif;padding:max(24px,env(safe-area-inset-top)) 16px max(24px,env(safe-area-inset-bottom))}
main{width:100%;max-width:22rem}
.mark{display:block;width:44px;margin:0 auto 14px}
h1{font:700 25px/1.3 title,serif;letter-spacing:-.025em;text-align:center;margin:0}
p{margin:6px 0 0;color:var(--muted);text-align:center}
form{margin:24px 0 0;padding:20px;border:1px solid var(--border);border-radius:8px;background:var(--card)}
label{display:block;font:11px/1.4 ui,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin:16px 0 6px}
label:first-of-type{margin-top:0}
input{display:block;width:100%;height:40px;font:inherit;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:var(--background);color:inherit;outline:none}
input:focus,button:focus-visible,a:focus-visible{outline:none;border-color:var(--muted);box-shadow:0 0 0 3px color-mix(in srgb,var(--muted) 35%,transparent)}
button,.button{display:flex;align-items:center;justify-content:center;width:100%;min-height:40px;font:500 12.5px/1.4 ui,monospace;padding:0 16px;border:1px solid var(--border);border-radius:8px;background:transparent;color:inherit;text-decoration:none;cursor:pointer}
button:hover,.button:hover{background:color-mix(in srgb,var(--foreground) 8%,transparent)}
.primary{margin-top:20px;background:var(--foreground);border-color:var(--foreground);color:var(--background)}
.primary:hover{background:color-mix(in srgb,var(--foreground) 90%,var(--background))}
main>.button{margin-top:12px}
form.quiet{padding:0;border:0;background:none}
[role=alert]{margin:0 0 16px;padding:8px 12px;border:1px solid color-mix(in srgb,var(--error) 40%,transparent);border-radius:4px;font:12.5px/1.5 ui,monospace;color:var(--error);text-align:left}
`;

/** components/lh-mark.tsx */
const MARK = `<svg class="mark" viewBox="0 0 806 806" aria-hidden="true" fill-rule="evenodd"><g transform="translate(-109.002299 -109.002299) matrix(.939904 0 0 .939904 30.769428 30.766742) matrix(-.232199 0 0 .232199 1384.403797 -416.791824)"><path fill="#949494" transform="matrix(.573992 -2.142166 2.142166 .573992 -5516.07298 4432.117471)" d="M1234.728,3305.937C871.642,3324.965 587,3624.915 587,3988.5C587,4365.734 893.266,4672 1270.5,4672C1647.734,4672 1954,4365.734 1954,3988.5C1954,3880.637 1928.472,3774.304 1879.503,3678.197L1794.243,3721.64C1836.356,3804.292 1858.31,3895.737 1858.31,3988.5C1858.31,4312.921 1594.921,4576.31 1270.5,4576.31C946.079,4576.31 682.69,4312.921 682.69,3988.5C682.69,3675.817 927.482,3417.86 1239.736,3401.496L1234.728,3305.937Z"/><g fill="var(--foreground)"><path transform="matrix(1.261034 0 0 1.261034 1170.373407 -2014.261188)" d="M1270.5,3305C893.266,3305 587,3611.266 587,3988.5C587,4365.734 893.266,4672 1270.5,4672C1647.734,4672 1954,4365.734 1954,3988.5C1954,3611.266 1647.734,3305 1270.5,3305ZM1270.5,3471.537C1555.819,3471.537 1787.463,3703.181 1787.463,3988.5C1787.463,4273.819 1555.819,4505.463 1270.5,4505.463C985.181,4505.463 753.537,4273.819 753.537,3988.5C753.537,3703.181 985.181,3471.537 1270.5,3471.537Z"/><circle transform="matrix(1.261034 0 0 1.261034 3139.627182 -45.007413)" cx="1270.5" cy="3988.5" r="683.5"/></g></g></svg>`;

/** `look` is the raw cookie value; only known colours get into the page. */
export interface PageContext { look?: string }

function page(title: string, body: string, { look }: PageContext, refresh = 0): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}<title>${escapeHtml(title)} · LearnHarness</title><link rel="apple-touch-icon" href="/apple-icon.png"><style>${lookStyle(look)}${STYLE}</style></head><body><main>${MARK}${body}</main></body></html>`;
}

const errorNote = (error: string) => error ? `<p role="alert">${escapeHtml(error)}</p>` : "";
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
const nameField = (name: string, more = "") => `<label for="name">Name</label><input id="name" name="name" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${escapeHtml(name)}"${name ? "" : " autofocus"}${more}>`;

export function loginPage({ error = "", name = "", next = "/", add = false, ...context }: { error?: string; name?: string; next?: string; add?: boolean } & PageContext): string {
	return page("Sign in", `<h1>${add ? "Another account" : "LearnHarness"}</h1><p>${add ? "Sign in once, then switch without a password." : "Sign in to continue learning."}</p>
<form method="post" action="/auth/login">${errorNote(error)}${hidden("next", next)}${add ? hidden("add", "1") : ""}
${nameField(name)}
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required${name ? " autofocus" : ""}>
<button class="primary">Sign in</button></form>${add ? '<a class="button" href="/">Cancel</a>' : ""}`, context);
}

export function setupPage({ error = "", name = "", ...context }: { error?: string; name?: string } & PageContext = {}): string {
	return page("Set up", `<h1>First account</h1><p>It also manages the others. This page closes afterwards.</p>
<form method="post" action="/auth/setup">${errorNote(error)}${nameField(name, ' maxlength="32"')}
<label for="password">Password, at least ${MIN_PASSWORD} characters</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>
<button class="primary">Create account</button></form>`, context);
}

/** If an instance never comes up, the way out must not depend on it. */
export function startingPage(context: PageContext = {}): string {
	return page("Starting", '<h1>Starting LearnHarness</h1><p>This takes a few seconds. The page reloads by itself.</p><form class="quiet" method="post" action="/auth/logout"><button>Sign out</button></form>', context, 2);
}

export function messagePage(title: string, text: string, context: PageContext = {}): string {
	return page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p><a class="button" href="/">Open LearnHarness</a>`, context);
}

export function deviceName(agent: string): string {
	if (/iPhone/.test(agent)) return "iPhone";
	if (/iPad/.test(agent)) return "iPad";
	if (/Electron/.test(agent)) return "Mac app";
	if (/Macintosh/.test(agent)) return "Mac";
	if (/Windows/.test(agent)) return "Windows";
	if (/Android/.test(agent)) return "Android";
	return "Other device";
}
