import * as path from "node:path";
import { SystemdInstances } from "./instances.ts";
import { OpenCloudConnections } from "./opencloud.ts";
import { createGateway } from "./server.ts";
import { Store } from "./store.ts";

const list = (value: string | undefined) => (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
const directory = process.env.STATE_DIRECTORY;
if (!directory) throw new Error("STATE_DIRECTORY is missing. Start the gateway through its systemd unit.");
const DAY_MS = 24 * 60 * 60 * 1000;

const store = new Store(directory);
const openCloud = new OpenCloudConnections(directory, process.env);
const instances = new SystemdInstances(path.join(directory, "instances"), list(process.env.LH_ALLOWED_HOSTS).join(","), (account) => openCloud.mount(account));
const server = createGateway({
	store, instances, openCloud,
	trustedProxies: new Set(list(process.env.LH_TRUSTED_PROXIES)),
	httpsOnly: process.env.LH_HTTPS_ONLY === "1",
	appUpdates: "/opt/learnharness/app-updates",
});
const port = Number(process.env.LH_GATEWAY_PORT ?? 3000);
server.listen(port, process.env.LH_GATEWAY_HOST ?? "0.0.0.0", () => console.log(`gateway listening on ${port}, ${store.list().length} accounts`));

for (const account of store.list()) {
	if (!account.locked) instances.start(account).catch((error: Error) => console.error(`could not start instance ${account.id}: ${error.message}`));
}
void openCloud.renew(store.list());
setInterval(() => void openCloud.renew(store.list()), DAY_MS).unref();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => { server.close(); server.closeAllConnections(); });
