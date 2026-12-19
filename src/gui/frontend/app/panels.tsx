import type { ComponentProps } from "react";
import { LoaderCircle } from "lucide-react";
import type { ViewPanel } from "./use-panels.ts";
import type { BoundAction } from "@/connection/connection.ts";
import type { ClientQueryResults, Query } from "../../../protocol/queries.ts";
import type { ClientActionResult } from "../../../protocol/actions.ts";
import type { SessionSnapshot } from "../../../protocol/session-snapshot.ts";
import { ToolSelection } from "@/features/chat/tools/tool-selection.tsx";
import { PanelDialog } from "@/ui/panel-dialog.tsx";
import { ModelManager } from "@/features/models/model-manager.tsx";
import { UsageReport } from "@/features/reports/usage-report.tsx";
import { ProviderAuth } from "@/features/auth/provider-auth.tsx";
import "@/features/reports/reports.css";

type PanelView = Exclude<ViewPanel, { kind: "settings" }>;
const titles: Record<PanelView["kind"], string> = {
	model: "模型", tools: "工具选择", auth: "认证",
	system: "系统提示词", help: "命令帮助",
	usage: "用量情况",
};

export function Panel({ panel, snapshot, send, query, onUsage, canSubmit, ...dialog }: Pick<ComponentProps<typeof PanelDialog>, "ref" | "close" | "restoreFocus"> & {
	panel: PanelView;
	snapshot: SessionSnapshot;
	query: Query;
	onUsage(value: ClientQueryResults["usage"]): void;
	send<A extends BoundAction>(action: A): Promise<ClientActionResult<A>>;
	canSubmit: boolean;
}) {
	function content() {
		switch (panel.kind) {
			case "model": return <ModelManager snapshot={snapshot} send={send} disabled={!canSubmit} />;
			case "tools": return <ToolSelection snapshot={snapshot} send={send} disabled={!canSubmit} />;
			case "auth": return <ProviderAuth providers={snapshot.providers} send={send} disabled={!canSubmit} />;
			case "system": return <pre className="system-prompt">{panel.text}</pre>;
			case "help": return snapshot.commands.map((command) => <p key={command.name}>
				<code>/{command.name}</code> {command.description}
				{command.origin && <span className="block text-muted-foreground text-[length:var(--text-caption)] [overflow-wrap:anywhere]">{command.origin}</span>}
			</p>);
			case "usage":
				return panel.value === "loading" ? <div className="report-inline report-empty" role="status">
					<LoaderCircle className="animate-spin shrink-0 size-[1em]" aria-hidden="true" /><span>正在查询用量…</span>
				</div> : <UsageReport value={panel.value} disabled={!canSubmit}
					onUse={async (creditId, requestId) => {
						const result = await send({ action: "consumeCodexCredit", creditId, requestId });
						if (result.usage) onUsage(result.usage);
						return result;
					}}
					onRefresh={() => query({ query: "usage", refresh: true }).then(onUsage)} />;
		}
	}
	return <PanelDialog {...dialog} title={titles[panel.kind]}>{content()}</PanelDialog>;
}
