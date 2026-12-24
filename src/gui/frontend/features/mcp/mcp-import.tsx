import { useMemo, useState } from "react";
import { mcpNameKey } from "../../../../harness/tools/mcp/editor.ts";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Switch } from "@/ui/controls/switch.tsx";
import { Input, Textarea } from "@/ui/controls/input.tsx";
import { analyzeMcpDraft, importMcpServers, mcpServerSummary, type McpDraft, type McpServerDraft } from "./mcp-draft.ts";

export function McpImport({ draft, disabled, apply, cancel }: {
	draft: McpDraft; disabled: boolean; apply: (draft: McpDraft) => void; cancel: () => void;
}) {
	const [text, setText] = useState("");
	const [servers, setServers] = useState<McpServerDraft[]>();
	const [replace, setReplace] = useState(new Set<number>());
	const [error, setError] = useState("");
	const groups = useMemo(() => {
		const entries = draft.servers.map(({ id, name }, index) => ({ id, name, index }));
		return Map.groupBy(entries, server => mcpNameKey(server.name));
	}, [draft.servers]);
	const imported = useMemo(() => servers && analyzeMcpDraft({ root: {}, servers }).servers, [servers]);
	const preview = imported?.map(({ server, issues }) => {
		const errors = issues.map(({ message }) => message);
		const matches = groups.get(mcpNameKey(server.name));
		const conflict = matches?.[0]?.name;
		if (conflict !== undefined && (conflict !== server.name || !replace.has(server.id))) errors.push(`与已有服务 ${conflict} 冲突，请改名${conflict === server.name ? "或确认替换" : ""}。`);
		return { server, errors, existing: matches?.find(item => item.name === server.name) };
	});
	return <fieldset className="mcp-import" disabled={disabled}>
		<div className="mcp-field-heading"><strong>导入服务</strong><Button variant="ghost" size="sm" onClick={cancel}>取消导入</Button></div>
		<p className="settings-description">粘贴完整 mcpServers 或单个服务对象。只导入服务，不改动全局选项，不执行命令或建立连接。</p>
		{!preview ? <>
			<Textarea className="settings-source" aria-label="导入 MCP JSON" value={text} onChange={(event) => { setText(event.target.value); setError(""); }} placeholder={'{"mcpServers": {"docs": {"url": "https://example.com/mcp"}}}'} />
			<Button variant="outline" size="sm" onClick={() => {
				try {
					setServers(importMcpServers(text));
					setError("");
				} catch (error) { setError(error instanceof Error ? error.message : String(error)); }
			}}>预览导入</Button>
		</> : <>
			{preview.map(({ server, errors, existing }, index) => <div className="mcp-import-row" key={server.id}>
				<Input aria-label={`导入服务名称 ${index + 1}`} value={server.name} onChange={(event) => {
					setServers(preview.map(({ server: item }) => item.id === server.id ? { ...item, name: event.target.value } : item));
					setReplace(new Set([...replace].filter((id) => id !== server.id)));
				}} />
				<span className="settings-description">{mcpServerSummary(server)}</span>
				{existing && <label className="mcp-replace">替换已有服务<Switch aria-label={`替换 ${server.name}`} checked={replace.has(server.id)} onCheckedChange={(checked) => setReplace((previous) => {
					const next = new Set(previous); if (checked) next.add(server.id); else next.delete(server.id); return next;
				})} /></label>}
				<Feedback message={errors.join("\n")} tone="error" />
			</div>)}
			<div className="settings-action-buttons"><Button size="sm" disabled={preview.some(({ errors }) => errors.length > 0)} onClick={() => {
				const next = [...draft.servers];
				for (const { server, existing } of preview) {
					if (existing) next[existing.index] = { ...server, id: existing.id };
					else next.push(server);
				}
				apply({ ...draft, servers: next });
			}}>导入到草稿</Button><Button variant="ghost" size="sm" onClick={() => { setServers(undefined); setReplace(new Set()); }}>返回修改 JSON</Button></div>
		</>}
		<Feedback message={error} tone="error" />
	</fieldset>;
}
