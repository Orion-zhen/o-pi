import { serializeSessionBranch } from "../../../harness/session/history/export.ts";
import type { WorkspaceSession } from "../../../harness/session/workspace-session.ts";
import { exportHtml } from "./html.ts";
import type { GuiEvent } from "../../shared/protocol/events.ts";

export async function exportSession(
	session: Pick<WorkspaceSession, "sessionManager" | "sessionId" | "state">,
	format: "jsonl" | "html",
	emit: (event: GuiEvent) => void,
): Promise<void> {
	if (format === "jsonl") {
		emit({ type: "download", name: `${session.sessionId}.jsonl`, mimeType: "application/x-ndjson", content: serializeSessionBranch(session.sessionManager) });
		return;
	}
	emit({ type: "download", name: `${session.sessionId}.html`, content: await exportHtml(session.sessionManager, session.state), mimeType: "text/html" });
}
