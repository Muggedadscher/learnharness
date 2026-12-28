/** Current optional learner-source preferences, wired by the server
 * composition root into the #157 policy seam. Mandatory #421 protection
 * stays in fs-shared; do NOT add a whole data/userData denial here. */
import os from "node:os";
import path from "node:path";
import { isWithin, type FileAccessPolicy } from "../agent/tools/file-access.ts";
import { readFileAccessSettings } from "../store/settings.ts";

export function expandFolder(folder: string, home: string = os.homedir()): string {
	if (folder === "~") return home;
	if (folder.startsWith("~/")) return path.join(home, folder.slice(2));
	if (!path.isAbsolute(folder)) throw new Error("Invalid file-access folder for this server filesystem");
	return path.resolve(folder);
}

/** Folders an operator opens to the file tools on a shared server: LH_SOURCE_ROOTS
 * (separated like PATH) and the study folder of the file manager (src/server/files.ts). Settings can narrow them, never widen them: on a server
 * the "learner's computer" also holds the server's own secrets. */
function operatorRoots(): string[] | null {
	const value = process.env.LH_SOURCE_ROOTS;
	if (value === undefined) return null;
	return [...value.split(path.delimiter), process.env.LH_FILES_MOUNT ?? ""].filter(Boolean).map((folder) => expandFolder(folder));
}

export function fileAccessPolicy(): FileAccessPolicy {
	const result = readFileAccessSettings();
	if (!result.ok) return { restricted: true, folders: [], error: result.error };
	const chosen = result.settings.folders.map((folder) => expandFolder(folder));
	const roots = operatorRoots();
	if (!roots) return { restricted: result.settings.restricted, folders: chosen };
	if (!result.settings.restricted) return { restricted: true, folders: roots };
	return { restricted: true, folders: [
		...chosen.filter((folder) => roots.some((root) => isWithin(folder, root))),
		...roots.filter((root) => chosen.some((folder) => isWithin(root, folder) && !isWithin(folder, root))),
	] };
}

/** Safe UI diagnostic, no raw JSON/file contents. A corrupt record must
 * not make the restriction toggle appear safely OFF while reads are blocked. */
export function fileAccessConfigurationError(): string | null {
	const result = readFileAccessSettings();
	return result.ok ? null : result.error;
}
