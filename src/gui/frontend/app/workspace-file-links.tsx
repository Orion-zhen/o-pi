import { useCallback, useMemo, type ReactNode } from "react";
import { isRemoteLocation } from "../../../harness/workspace/remote/connections/target.ts";
import type { Query, WorkspaceQuery } from "../../../protocol/queries.ts";
import { fileResourceUrl } from "../../shared/file-resource.ts";
import { useRemote } from "@/connection/use-remote.ts";
import type { SessionView } from "@/features/sessions/session-state.ts";
import { FileLinksContext, fileLinkResolver } from "@/ui/content/file-links.ts";
import { ImagePreviewButton } from "@/ui/media/image-preview.tsx";
import type { Navigation } from "./use-gui.ts";

function WorkspaceImage({ query, cwd, path, label, hint }: { query: Query<WorkspaceQuery>; cwd: string; path: string; label: string; hint: string }) {
	const load = useCallback(async () => {
		const { content } = await query({ query: "previewFile", cwd, path });
		if (content.kind === "unavailable") throw new Error(content.reason);
		return content.kind === "image" ? fileResourceUrl(content) : undefined;
	}, [query, cwd, path]);
	const { result } = useRemote(load);
	if (result.state === "error") return <span role="alert">{result.message}</span>;
	const src = result.state === "ready" ? result.value : undefined;
	return <ImagePreviewButton src={src} alt={label} hint={hint}>
		<img className="attachment" src={src} alt={label} loading="lazy" />
	</ImagePreviewButton>;
}

export function WorkspaceFileLinks({ workspace, session, documentPath, openExternally, children }: {
	workspace: Pick<Navigation, "cwd" | "openFile" | "setError" | "workspaceQuery">;
	session: SessionView; documentPath?: string; openExternally?: boolean; children: ReactNode;
}) {
	const { cwd, openFile, setError, workspaceQuery } = workspace;
	const homeDirectory = session.state === "ready" ? session.snapshot.homeDirectory : undefined;
	const fileLinks = useMemo(() => {
		if (homeDirectory === undefined) return null;
		const links = {
			resolve: fileLinkResolver(cwd, homeDirectory, documentPath),
			renderImage: (path: string, label: string, hint: string) => <WorkspaceImage query={workspaceQuery} cwd={cwd} path={path} label={label} hint={hint} />,
		};
		const desktop = openExternally && !isRemoteLocation(cwd) && window.opi;
		if (!desktop) return { ...links, openFile };
		return { ...links, openFile(path: string) {
			void desktop.openFile(cwd, path).catch((error: unknown) => setError(`无法打开文件：${error instanceof Error ? error.message : String(error)}`));
		} };
	}, [cwd, homeDirectory, documentPath, openFile, setError, openExternally, workspaceQuery]);
	return <FileLinksContext value={fileLinks}>{children}</FileLinksContext>;
}
