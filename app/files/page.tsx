import { FilesView } from "@/components/files-view";

export const dynamic = "force-dynamic";

/** The study folder (docs/self-hosting-linux.md). ?path= is the open folder,
 * so that Back leads to the folder before; ?trash shows deleted items. */
export default async function FilesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const { path, trash } = await searchParams;
	return <FilesView path={typeof path === "string" ? path : ""} trash={trash !== undefined} />;
}
