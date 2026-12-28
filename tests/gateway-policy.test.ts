/** What one account's LearnHarness accepts once it stands behind the sign-in gateway. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../proxy.ts";
import { apiRequestRefusal, gatewayRefusal } from "../src/server/desktop-access.ts";

const secret = "c".repeat(64), header = "x-learnharness-gateway";

it("fails closed for a missing, wrong or unusably short secret", () => {
	const headers = (value?: string) => new Headers(value === undefined ? {} : { [header]: value });
	assert.equal(gatewayRefusal(headers(), {}), undefined, "no gateway, no change");
	for (const value of [undefined, "", "wrong", `${secret}, ${secret}`, "d".repeat(64)]) assert(gatewayRefusal(headers(value), { LH_GATEWAY_SECRET: secret }), String(value));
	assert(gatewayRefusal(headers(""), { LH_GATEWAY_SECRET: "" }));
	assert(gatewayRefusal(headers("abc"), { LH_GATEWAY_SECRET: "abc" }));
	assert.equal(gatewayRefusal(headers(secret), { LH_GATEWAY_SECRET: secret }), undefined);
	assert(apiRequestRefusal(new Request("http://127.0.0.1/api/uploads", { method: "POST" }), { LH_GATEWAY_SECRET: secret }), "streamed routes that skip the Proxy");
	assert(apiRequestRefusal(new Request("http://127.0.0.1/api/chats", { method: "POST", headers: { [header]: secret, "sec-fetch-site": "cross-site" } }), { LH_GATEWAY_SECRET: secret }), "the cross-site check stays");
});

it("covers pages, which are rendered with the transcript, and encoded API spellings", () => {
	const saved = process.env.LH_GATEWAY_SECRET;
	const status = (path: string, headers: Record<string, string> = {}, method = "GET") => proxy(new NextRequest(`http://127.0.0.1:3000${path}`, { method, headers })).status;
	try {
		delete process.env.LH_GATEWAY_SECRET;
		assert.equal(status("/chat/chat_1"), 200);
		for (const path of ["/api/chats", "/%61pi/chats", "/ap%69/chats"]) assert.equal(status(path, { "sec-fetch-site": "cross-site" }, "POST"), 403, path);
		process.env.LH_GATEWAY_SECRET = secret;
		for (const path of ["/", "/chat/chat_1", "/manifest.webmanifest", "/api/chats"]) {
			assert.equal(status(path), 403, path);
			assert.equal(status(path, { [header]: secret }), 200, path);
		}
	} finally {
		if (saved === undefined) delete process.env.LH_GATEWAY_SECRET; else process.env.LH_GATEWAY_SECRET = saved;
	}
});

it("every account's instance runs as its own Linux user", () => {
	const unit = readFileSync(new URL("../deploy/linux/learnharness@.service", import.meta.url), "utf8");
	assert.match(unit, /^DynamicUser=yes$/m);
	assert.match(unit, /^User=lh-%i$/m, "the default name is shared by all instances");
});
