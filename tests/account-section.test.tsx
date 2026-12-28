/** Settings > Account against a stand-in for the gateway's /auth routes. */
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AccountSection } from "../components/settings/account-section.tsx";
import type { AccountOverview } from "../components/account.ts";

const names = ["React", "window", "document", "Element", "HTMLElement", "FormData", "IS_REACT_ACT_ENVIRONMENT"] as const;
const saved = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const originalFetch = globalThis.fetch;
const overview: AccountOverview = {
	id: "a1", name: "Anna", admin: true, signedIn: [{ id: "a2", name: "Ben" }],
	accounts: [{ id: "a2", name: "Ben", locked: false }], devices: [{ name: "iPhone", seenAt: 0, current: true }], openCloud: null,
};
let root: Root, sent: [string, Record<string, string>][], went: string[], answer: () => Response;
const button = (name: string) => [...document.querySelectorAll("button")].find((entry) => (entry.getAttribute("aria-label") ?? entry.textContent) === name);
const press = async (name: string) => { const target = button(name); assert(target, name); await act(async () => { target.dispatchEvent(new window.Event("click", { bubbles: true })); }); };

async function render(account: AccountOverview = overview) {
	globalThis.fetch = async (url, init) => {
		if (!init?.body) return Response.json(account);
		sent.push([String(url), Object.fromEntries(init.body as URLSearchParams)]);
		return answer();
	};
	await act(async () => { root.render(<AccountSection leave={(path) => { went.push(path); }} />); });
}
beforeEach(() => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	/** linkedom has no FormData for forms. */
	class FormValues { constructor(private form: HTMLFormElement) {} *[Symbol.iterator]() { for (const input of this.form.querySelectorAll("input")) yield [input.getAttribute("name"), input.getAttribute("value") ?? "typed"]; } }
	Object.assign(globalThis, { React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, FormData: FormValues, IS_REACT_ACT_ENVIRONMENT: true });
	root = createRoot(document.querySelector("#root")!);
	sent = []; went = []; answer = () => Response.json(overview);
});
afterEach(async () => {
	await act(async () => root.unmount());
	globalThis.fetch = originalFetch;
	for (const [name, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name);
});

describe("account settings", () => {
	it("shows the other accounts only to one that manages them", async () => {
		await render({ ...overview, admin: false, accounts: [], signedIn: [] });
		assert(!document.querySelector('[data-testid="account-management"]'));
		assert(button("Sign out") && button("Change…"));
	});
	it("locks at once, but deletes only after the own password", async () => {
		await render();
		await press("Lock: Ben");
		await press("Delete: Ben");
		assert.deepEqual(sent, [["/auth/accounts/lock", { account: "a2" }]]);
		answer = () => Response.json({ error: "Your own password is wrong." }, { status: 400 });
		await act(async () => { document.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		assert.deepEqual(sent[1], ["/auth/accounts/delete", { current: "typed", account: "a2" }]);
		assert.equal(document.querySelector('form [role="alert"]')?.textContent, "Your own password is wrong.", "the form stays open with the reason");
	});
	it("follows the server after switching, signing out and an ended sign-in", async () => {
		await render();
		answer = () => Response.json({ next: "/" });
		await press("Switch: Ben");
		answer = () => Response.json({ error: "Please sign in again." }, { status: 401 });
		await press("Sign out");
		assert.deepEqual(went, ["/", "/auth/login"]);
	});
});
