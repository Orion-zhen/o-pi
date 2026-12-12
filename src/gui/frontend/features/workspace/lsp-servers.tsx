import { useCallback } from "react";
import { useRemote } from "@/connection/use-remote.ts";
import { ChevronRight, RefreshCw } from "lucide-react";
import type { Query, WorkspaceQuery } from "../../../../harness/runtime/presentation/protocol/queries.ts";
import type { LspServerInfo } from "../../../../harness/runtime/presentation/lsp.ts";
import { Button } from "@/ui/button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { SettingsSection } from "@/forms/settings-controls.tsx";
import "./lsp-servers.css";

interface Props { cwd: string | undefined; query: Query<WorkspaceQuery>; connected: boolean; active: boolean }
export function LspServers({ cwd, ...props }: Props) {
	return cwd ? <WorkspaceServers key={cwd} {...props} cwd={cwd} />
		: <SettingsSection title="LSP 服务器"><p className="settings-empty">未选择工作区</p></SettingsSection>;
}

function WorkspaceServers({ cwd, query, connected, active }: Omit<Props, "cwd"> & { cwd: string }) {
	const load = useCallback(() => query({ query: "lspServers", cwd }), [cwd, query]);
	const { result, refresh } = useRemote(load, connected && active);
	const loading = result.state === "loading";
	return <SettingsSection title="LSP 服务器" actions={<Button variant="ghost" size="sm" disabled={!connected || loading} onClick={() => void refresh()}>
		<RefreshCw aria-hidden="true" />刷新
	</Button>}>
		<Feedback message={!connected ? "连接已断开，恢复后重新检查" : ""} />
		{connected && <>
			<p className="settings-description">当前工作区：<code>{cwd}</code></p>
			<Feedback message={loading ? "检查中…" : ""} />
			<Feedback compact message={result.state === "error" ? result.message : ""} tone="error" />
			{result.state === "ready" && <>
				<p className="settings-description">配置来源：<code>{result.value.path}</code></p>
				{result.value.servers.length === 0 && <p className="settings-empty">未配置 LSP 服务器</p>}
				<div className="lsp-server-list" aria-busy={loading}>{result.value.servers.map((server) => <ServerRow key={server.id} server={server} />)}</div>
			</>}
		</>}
	</SettingsSection>;
}

function ServerRow({ server }: { server: LspServerInfo }) {
	const transport = server.transport;
	const availability = transport.type === "tcp" ? "tcp" : transport.executable === null ? "missing" : "found";
	return <Collapsible className="lsp-server" asChild><article aria-label={`LSP 服务器 ${server.id}`}>
		<CollapsibleTrigger asChild><Button variant="ghost" className="lsp-server-summary disclosure-trigger" aria-label={`查看 ${server.id} 详情`}>
			<ChevronRight className="disclosure-chevron" aria-hidden="true" />
			<span className="lsp-server-name"><strong>{server.id}</strong><span>{server.languages.join(", ")}</span></span>
			<span className="lsp-server-availability" data-availability={availability}>{availability === "tcp" ? "TCP" : availability === "found" ? "可用" : "不可用"}</span>
		</Button></CollapsibleTrigger>
		<CollapsibleContent lazy><div className="lsp-server-details">
			<dl><dt>{transport.type === "stdio" ? "启动命令" : "TCP 地址"}</dt><dd><code>{transport.type === "stdio"
				? JSON.stringify([transport.command, ...transport.args])
				: `${transport.host.includes(":") ? `[${transport.host}]` : transport.host}:${transport.port}`}</code></dd>
				{transport.type === "stdio" && transport.executable !== null && <><dt>可执行文件</dt><dd><code>{transport.executable}</code></dd></>}
			</dl>
			{transport.type === "stdio" && transport.executable === null && <p className="settings-description">请确认工作区所在机器已安装该命令，且可通过 PATH 或配置路径找到。</p>}
		</div></CollapsibleContent>
	</article></Collapsible>;
}
