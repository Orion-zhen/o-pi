import type { ComponentProps } from "react";
import { LoaderCircle } from "lucide-react";
import type { ViewPanel } from "./use-panels.ts";
import { useOperation } from "@/connection/use-operation.ts";
import type { BoundAction, Send } from "@/connection/connection.ts";
import type { ClientActionResult } from "../../../harness/runtime/presentation/protocol/actions.ts";
import { SessionHistory } from "@/features/sessions/session-history.tsx";
import type { SidebarView } from "./use-gui.ts";
import type { SessionSnapshot } from "../../../harness/runtime/presentation/protocol/state.ts";
import { MarkdownText } from "@/ui/content/markdown.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { ToolSelection } from "@/features/chat/tools/tool-selection.tsx";
import { Input } from "@/ui/input.tsx";
import { PanelDialog } from "@/ui/panel-dialog.tsx";
import { ModelManager } from "@/features/models/model-manager.tsx";
import { UsageReport } from "@/features/reports/usage-report.tsx";
import { ProviderAuth } from "@/features/auth/provider-auth.tsx";
import "@/features/reports/reports.css";

type PanelView = Exclude<ViewPanel, { kind: "settings" }>;
const titles: Record<PanelView["kind"], string> = {
	model: "模型", tools: "工具选择", sessions: "会话列表", auth: "认证",
	import: "导入会话", system: "系统提示词", help: "命令帮助",
	lastReply: "最后回复", usage: "用量情况",
};

export function Panel({ panel, snapshot, history, send, canSubmit, ...dialog }: Pick<ComponentProps<typeof PanelDialog>, "ref" | "close" | "restoreFocus"> & {
	panel: PanelView;
	snapshot: SessionSnapshot;
	history: SidebarView["history"];
	send<A extends BoundAction>(action: A): Promise<ClientActionResult<A>>;
	canSubmit: boolean;
}) {
	function content() {
		switch (panel.kind) {
			case "model": return <ModelManager initialQuery={panel.query ?? ""} snapshot={snapshot} send={send} disabled={!canSubmit} />;
			case "tools": return <ToolSelection snapshot={snapshot} send={send} disabled={!canSubmit} />;
			case "sessions": return <SessionHistory {...history} close={dialog.close} full />;
			case "auth": return <ProviderAuth providers={snapshot.providers} send={send} disabled={!canSubmit} />;
			case "import": return <ImportSession send={send} close={dialog.close} />;
			case "system": return <pre className="system-prompt">{panel.text}</pre>;
			case "help": return snapshot.commands.map((command) => <p key={command.name}>
				<code>/{command.name}</code> {command.description}
				{command.origin && <span className="block text-muted-foreground text-[length:var(--text-caption)] [overflow-wrap:anywhere]">{command.origin}</span>}
			</p>);
			case "lastReply": return <MarkdownText text={panel.text} />;
			case "usage":
				return panel.value === "loading" ? <div className="report-inline report-empty" role="status">
					<LoaderCircle className="animate-spin shrink-0 size-[1em]" aria-hidden="true" /><span>正在查询用量…</span>
				</div> : <UsageReport value={panel.value} disabled={!canSubmit}
					onUse={(creditId, requestId) => send({ action: "consumeCodexCredit", creditId, requestId })}
					onRefresh={() => send({ action: "view", view: "usage", refresh: true })} />;
		}
	}
	return <PanelDialog {...dialog} title={titles[panel.kind]}>{content()}</PanelDialog>;
}

function ImportSession({ send, close }: { send: Send; close: () => void }) {
	const { run, pending, error } = useOperation(async (file: File) => send({ action: "import", content: await file.text() }), close);
	return <>
		<label>选择 JSONL 文件<Input type="file" accept=".jsonl" disabled={pending} onChange={(event) => {
			const file = event.target.files?.[0];
			if (file) void run(file);
		}} /></label>
		<Feedback compact tone="error" message={error} />
	</>;
}
