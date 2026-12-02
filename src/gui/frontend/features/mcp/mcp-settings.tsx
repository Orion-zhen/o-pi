import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Copy, Import, Plus, Server } from "lucide-react";
import { AnimatePresence } from "motion/react";
import type { GlobalQuery, Query } from "../../../shared/protocol/queries.ts";
import { validateMcpConfig } from "../../../shared/config/mcp-validation.ts";
import type { ConfigCommand } from "@/connection/connection.ts";
import type { McpConfigDocument } from "../../../shared/config/mcp.ts";
import { ConfigDocument } from "@/forms/config-document.tsx";
import { Button } from "@/ui/button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { Switch } from "@/ui/switch.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import { ConfirmAction } from "@/ui/confirm-action.tsx";
import { SourceEditor } from "@/forms/source-editor.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { SettingsSection, SettingsSourceButton } from "@/forms/settings-controls.tsx";
import { useSettingsDraft, useSettingsState } from "@/forms/drafts.tsx";
import { copyMcpServer, createMcpServer, mcpDraftIssues, mcpServerSummary, remoteMcpTransport, nextMcpName, type McpDraft, type McpServerDraft } from "./mcp-draft.ts";
import { discardMcpEditor, mcpDraftChanged, mcpEditorView, mcpForm, readMcpSource, savedMcpSource } from "./mcp-editor.ts";
import { McpServerForm } from "./mcp-server-form.tsx";
import { McpImport } from "./mcp-import.tsx";
import "./mcp-settings.css";

export function McpSettings({ query, send, disabled }: { query: Query<GlobalQuery>; send: ConfigCommand; disabled: boolean }) {
	const load = useCallback(() => query({ query: "mcpConfig" }), [query]);
	return <ConfigDocument title="MCP 服务" load={load}>{(initial) => <McpEditor initial={initial} send={send} disabled={disabled} />}</ConfigDocument>;
}

function McpEditor({ initial, send, disabled }: { initial: McpConfigDocument; send: ConfigCommand; disabled: boolean }) {
	const [original, setOriginal] = useState(initial.content);
	const saved = useMemo(() => savedMcpSource(original), [original]);
	const [state, setState] = useState(() => mcpForm(saved));
	const { saving } = useSettingsState();
	const [expanded, setExpanded] = useState<number>();
	const [importing, setImporting] = useState(false);
	const sourceView = state.mode === "source";
	const view = useMemo(() => mcpEditorView(state), [state]);
	const { content, value } = view;
	const dirty = content !== saved.content && (state.sourceEdited || mcpDraftChanged(saved.parsed.state === "parsed" ? saved.parsed.value : undefined, value));
	const blocked = disabled || saving;
	const sourceErrors = state.mode === "source" ? (state.parsed.state === "parsed" ? validateMcpConfig(state.parsed.value) : [state.parsed.message]) : [];
	const servers = state.mode === "form" ? mcpDraftIssues(state.draft.servers) : [];
	const rootErrors = state.mode === "form" ? validateMcpConfig(state.draft.root) : [];
	const invalid = sourceView ? sourceErrors.length > 0 : rootErrors.length > 0 || servers.some(({ issues }) => issues.length > 0);
	const discard = () => {
		setState(discardMcpEditor(saved, state));
		setImporting(false);
	};
	useSettingsDraft("mcp", {
		title: "MCP 服务", blocked: disabled,
		plan: !dirty ? { state: "clean" } : view.state !== "parsed" || invalid ? { state: "invalid" } : { state: "ready", save: async () => {
			await send({ action: "saveMcpConfig", original, content: view.content });
			setOriginal(view.content);
			setState(state.mode === "form"
				? { ...state, source: view.content, baselineDraft: state.draft, sourceEdited: false }
				: { ...state, sourceEdited: false });
		} },
		discard,
	});
	let form: ReactNode;
	if (state.mode === "form") {
		const { draft } = state;
		const changeDraft = (draft: McpDraft) => setState({ ...state, draft });
		const changeServer = (server: McpServerDraft) => changeDraft({ ...draft, servers: draft.servers.map((item) => item.id === server.id ? server : item) });
		const add = (base?: McpServerDraft) => {
			const name = nextMcpName(draft, base ? `${base.name}-copy` : undefined);
			const server = base ? copyMcpServer(base, name) : createMcpServer(name, { command: "" });
			changeDraft({ ...draft, servers: [...draft.servers, server] }); setExpanded(server.id); setImporting(false);
		};
		form = <>
			<div className="mcp-toolbar"><span className="settings-description">{draft.servers.length} 个服务</span>
				<div className="settings-action-buttons"><Button variant="outline" size="sm" disabled={blocked} onClick={() => setImporting(!importing)}><Import />导入配置</Button>
					<Button size="sm" disabled={blocked} onClick={() => add()}><Plus />添加服务</Button></div>
			</div>
			<AnimatePresence initial={false}>{importing && <Reveal key="import"><McpImport draft={draft} disabled={blocked} apply={(next) => { changeDraft(next); setImporting(false); }} cancel={() => setImporting(false)} /></Reveal>}</AnimatePresence>
			<div className="mcp-server-list"><AnimatePresence initial={false}>
				{draft.servers.length === 0 && <Reveal key="empty"><div className="mcp-empty"><Server aria-hidden="true" /><strong>连接你的工具与数据</strong><p>添加本地进程或远程 HTTP 服务，也可以直接导入已有配置。</p></div></Reveal>}
				{servers.map(({ server, issues }) => {
					const editable = !("raw" in server);
					const open = expanded === server.id;
					const name = server.name || "未命名服务";
					return <Reveal key={server.id} className="mcp-server-entry"><Collapsible open={open} onOpenChange={(next) => setExpanded(next ? server.id : undefined)} asChild>
						<article className="mcp-server" aria-label={`MCP 服务 ${name}`}>
							<div className="mcp-server-heading">
								<CollapsibleTrigger asChild><button type="button" className="mcp-server-summary" aria-label={`编辑 ${name}`}>
									<span className="mcp-server-name">{name}{issues.length > 0 && <span className="mcp-error-badge">需修复</span>}</span>
									<span className="mcp-server-address">{editable && remoteMcpTransport(server.config) ? "HTTP" : "本地进程"} · <span>{mcpServerSummary(server)}</span></span>
								</button></CollapsibleTrigger>
								<div className="mcp-server-actions">
									<Switch aria-label={name} checked={!editable || server.config.enabled !== false} disabled={blocked || !editable} onCheckedChange={editable ? (enabled) => {
										const next = { ...server.config }; if (enabled) delete next.enabled; else next.enabled = false;
										changeServer({ ...server, config: next });
									} : undefined} />
									<IconButton size="icon-sm" label={`复制服务 ${name}`} tooltip="复制服务" disabled={blocked} onClick={() => add(server)}><Copy /></IconButton>
									<ConfirmAction label={`删除服务 ${name}`} tooltip="删除服务 · 保存生效" disabled={blocked} allowShortcut
										confirm={() => { changeDraft({ ...draft, servers: draft.servers.filter(({ id }) => id !== server.id) }); }} />
									<CollapsibleTrigger className="disclosure-trigger" asChild><Button variant="ghost" size="icon-sm" aria-label={`${open ? "收起" : "展开"} ${name}`}><ChevronRight className="disclosure-chevron" /></Button></CollapsibleTrigger>
								</div>
							</div>
							<CollapsibleContent lazy>{editable ? <McpServerForm server={server} issues={issues} disabled={blocked} change={changeServer} />
								: <Feedback message="服务配置不是对象，请使用 JSON 修复或重新添加" tone="error" />}</CollapsibleContent>
						</article>
					</Collapsible></Reveal>;
				})}</AnimatePresence></div>
			<Feedback message={rootErrors.length ? `${rootErrors.join("\n")}\n请使用 JSON 修复。` : ""} tone="error" />
			<Feedback message={content === undefined ? "请修正重复的服务名或键，再切换 JSON" : ""} tone="error" />
		</>;
	}
	return <SettingsSection title="MCP 服务" source={sourceView} actions={<SettingsSourceButton file={initial.path} source={sourceView} disabled={blocked || sourceView && value === undefined} onClick={content === undefined ? undefined : () => {
		const source = !dirty ? saved : state.mode === "source" ? state : readMcpSource(content, state.sourceEdited);
		setState(sourceView ? mcpForm(source) : source);
		setImporting(false); setExpanded(undefined);
	}} />}>
		{!sourceView && <p className="settings-description">全局配置 · 新会话或 /reload 后生效。此处开关不表示连接状态。</p>}
		{state.mode === "source" ? <>
			<SourceEditor file={initial.path} label="全局 MCP JSON" value={state.content} disabled={blocked} onChange={(content) => setState(content === saved.content ? saved : readMcpSource(content, true))} />
			<Feedback message={sourceErrors.join("\n")} tone="error" />
		</> : form}
		{!sourceView && <p className="settings-description">仅配置可信服务。遮蔽不加密配置文件，凭据建议使用 ${"{ENV_NAME}"}。受信任项目的同名配置可能覆盖全局配置。</p>}
	</SettingsSection>;
}
