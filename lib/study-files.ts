/** The study folder: shared by its page, the attach picker and the server.
 * A path is relative to the study folder, "/"-separated, "" is the folder itself. */
export interface StudyEntry { name: string; folder: boolean; size: number; modified: string | null; /** The storage still checks a fresh upload. */ busy?: true }
export interface StudyFolder { path: string; entries: StudyEntry[]; /** Where the agent reads this folder; null when it cannot. */ mount: string | null }
export interface StudyTrashItem { key: string; name: string; /** Former folder, relative to the study folder. */ from: string; folder: boolean; size: number | null; deleted: string | null }
/** An account's own OpenCloud, behind the sign-in gateway: null until it is
 * connected, and until its study folder is chosen ("/": the whole space). */
export interface OpenCloudState { user: string | null; folder: string | null }
/** Whether there is a study folder; `openCloud` only where accounts connect their own. */
export interface StudyStatus { configured: boolean; openCloud?: OpenCloudState }
export type StudyChange =
	| { action: "create-folder"; path: string; name: string }
	| { action: "rename"; path: string; name: string }
	| { action: "move"; path: string; to: string }
	| { action: "delete"; path: string }
	| { action: "restore"; key: string };

export const joinStudyPath = (folder: string, name: string) => folder ? `${folder}/${name}` : name;
export const studyParent = (path: string) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
export const studyName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Why this cannot be a file or folder name, or null. */
export function studyNameProblem(name: string): string | null {
	if (!name.trim()) return "Enter a name.";
	if (name !== name.trim() || name.endsWith(".")) return "A name cannot start or end with a space, or end with a dot.";
	if (name.startsWith(".")) return "A name cannot start with a dot.";
	if (/[\x00-\x1f\x7f/\\:*?"<>|`]/.test(name)) return "A name cannot contain / \\ : * ? \" < > | `";
	if (new TextEncoder().encode(name).length > 200) return "This name is too long.";
	return null;
}

/** "Notes.pdf" → "Notes (2).pdf". */
export function numberedName(name: string, taken: (name: string) => boolean): string {
	if (!taken(name)) return name;
	const dot = name.lastIndexOf(".");
	const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
	for (let number = 2; ; number++) {
		const next = `${stem} (${number})${extension}`;
		if (!taken(next)) return next;
	}
}
