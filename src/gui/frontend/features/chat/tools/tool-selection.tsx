import { useCallback, useId, useState } from "react";
import { resize } from "motion";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { LoaderCircle, Save } from "lucide";
import { MorphIcon } from "morphicons/react";
import { LayoutGroup, motion } from "motion/react";
import type { SessionSnapshot } from "../../../../../protocol/session-snapshot.ts";
import { isEditableTool, TOOL_PRESETS, type ToolPreset } from "../../../../../harness/tools/defaults/types.ts";
import type { McpExposure } from "../../../../../harness/tools/mcp/types.ts";
import type { Send } from "@/connection/connection.ts";
import type { ClientAction } from "../../../../../protocol/actions.ts";
import { useOperation } from "@/connection/use-operation.ts";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Checkbox } from "@/ui/controls/checkbox.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/controls/toggle-group.tsx";
import { SearchInput } from "@/ui/controls/search-input.tsx";
import { settle } from "@/ui/motion/transitions.ts";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";
import { McpExposureLabel } from "@/features/mcp/mcp-exposure.tsx";
import { isRemoteLocation } from "../../../../../harness/workspace/remote/connections/target.ts";

type Tool = SessionSnapshot["tools"][number];
type McpGroup = { name: string; enabled: boolean; exposure: McpExposure | "mixed"; visible: Tool[]; selected: number; total: number };
type ChangeTool = (name: string, enabled: boolean) => void;
const presetLabels: Record<ToolPreset, string> = {
	vanilla: "Vanilla", "web-chat": "Web Chat", offline: "Offline", "no-tools": "No Tools",
};

export function ToolSelection({ snapshot, send, disabled: blocked }: { snapshot: Pick<SessionSnapshot, "cwd" | "tools" | "modelTools" | "toolDefaultsChanged" | "toolPreset">; send: Send; disabled: boolean }) {
	const remote = isRemoteLocation(snapshot.cwd);
	const groupId = useId();
	const [filter, setFilter] = useState("");
	const [saved, setSaved] = useState(false);
	const operation = useOperation((action: Extract<ClientAction, { action: "tool" | "toolPreset" | "persistTools" }>) => send(action), (_, action) => {
		if (action.action === "persistTools") setSaved(true);
	});
	const { run, error } = operation;
	const changeTool: ChangeTool = (name, enabled) => run({ action: "tool", name, enabled });
	const pending = operation.state.state === "pending" ? operation.state.args[0].action : null;
	const saving = pending === "persistTools";
	const applying = pending === "toolPreset";
	const disabled = blocked || operation.pending;
	const query = filter.trim().toLocaleLowerCase();
	const matches = new Set(snapshot.tools.filter((tool) => !query ||
		`${tool.name} ${tool.description} ${tool.mcpServer?.name ?? ""} ${tool.mcpServer?.tool ?? ""}`.toLocaleLowerCase().includes(query),
	));
	const mcp = snapshot.tools.filter(tool => tool.mcp);
	const codemode = snapshot.tools.find(tool => !tool.mcp && tool.name === "codemode");
	const enabled = snapshot.modelTools.includes("codemode");
	const builtin = snapshot.tools.filter(tool => !tool.mcp && tool !== codemode && matches.has(tool));
	const children = enabled ? builtin.filter(tool => tool.exposure !== "model-only") : [];
	const peers = enabled ? builtin.filter(tool => tool.exposure === "model-only" && tool.name !== "tool_search") : builtin;
	const showCodemode = codemode && (matches.has(codemode) || children.length > 0);
	const hasResults = showCodemode || peers.length || children.length || mcp.some(tool => matches.has(tool));
	return <LayoutGroup id={groupId}><div className="tool-selection">
		<div className="tool-selection-toolbar">
			<div className="tool-selection-search">
				<SearchInput icon={Search} aria-label="筛选工具" placeholder="筛选工具或 MCP 服务" value={filter} onValueChange={setFilter} />
			</div>
			{snapshot.toolDefaultsChanged !== null && <Button title={remote ? "保存为远端项目默认" : "保存为用户默认"} disabled={disabled || !snapshot.toolDefaultsChanged} aria-busy={saving} onClick={() => { setSaved(false); run({ action: "persistTools" }); }}>
				<MorphIcon icon={saving ? LoaderCircle : Save} spring="smooth" size="1em" className={saving ? "animate-spin" : undefined} />{remote ? "保存项目默认" : "保存默认"}
			</Button>}
		</div>
		<Feedback compact message={error} tone="error" />
		<Feedback message={saved && snapshot.toolDefaultsChanged === false ? "已保存默认工具" : ""} tone="success" />
		<ToggleGroup animated className="tool-selection-presets" type="single" size="sm" value={snapshot.toolPreset ?? ""}
			disabled={disabled} aria-label="内置工具预设" aria-busy={applying}
			onValueChange={(value) => {
				const preset = TOOL_PRESETS.find((preset) => preset === value);
				if (preset) run({ action: "toolPreset", preset });
			}}>
			{TOOL_PRESETS.map((preset) => <ToggleGroupItem key={preset} value={preset}>
				{presetLabels[preset]}
			</ToggleGroupItem>)}
		</ToggleGroup>
		{!hasResults && <p className="tool-selection-empty" role="status">没有匹配的工具</p>}
		{showCodemode && <ToolChoice tool={codemode} change={changeTool} disabled={disabled} />}
		{children.length > 0 && <div className="tool-selection-children">
			{children.map((tool) => <ToolChoice key={tool.name} tool={tool} change={changeTool} disabled={disabled} nested />)}
		</div>}
		{peers.map((tool) => <ToolChoice key={tool.name} tool={tool} change={changeTool} disabled={disabled} />)}
		{mcp.length > 0 && <McpToolSelection tools={mcp} matches={matches} query={query} send={send} disabled={disabled} changeTool={changeTool} />}
	</div></LayoutGroup>;
}

function McpToolSelection({ tools, matches, query, send, disabled, changeTool }: { tools: Tool[]; matches: Set<Tool>; query: string; send: Send; disabled: boolean; changeTool: ChangeTool }) {
	const id = useId();
	const servers = new Map<string, McpGroup>();
	const visibleShared: Tool[] = [];
	for (const tool of tools) {
		if (!tool.mcpServer) {
			if (matches.has(tool)) visibleShared.push(tool);
			continue;
		}
		const { name, exposure } = tool.mcpServer;
		const group: McpGroup = servers.get(name) ?? { name, enabled: tool.available, exposure, visible: [], selected: 0, total: 0 };
		if (group.exposure !== exposure) group.exposure = "mixed";
		if (matches.has(tool)) group.visible.push(tool);
		if (tool.enabled) group.selected++;
		group.total++;
		servers.set(name, group);
	}
	const visibleServers = [...servers.values()].filter(group => group.visible.length);
	const { run: changeSelection, pending, error } = useOperation(async (names: string[], enabled: boolean, resources: Tool[] = []) => {
		if (names.length > 0) await send({ action: "mcpServers", names, enabled });
		for (const tool of resources) {
			if (tool.enabled !== enabled) await send({ action: "tool", name: tool.name, enabled });
		}
	});
	const blocked = disabled || pending;
	const states = [...visibleServers.map((group) => group.enabled), ...visibleShared.map((tool) => tool.enabled)];
	const checked = states.every(Boolean) ? true : states.some(Boolean) ? "indeterminate" : false;
	return <section className="tool-selection-mcp" aria-labelledby={id} hidden={!states.length}>
		<div className="mcp-selection-heading">
			<Checkbox id={`${id}-toggle`} checked={checked} disabled={blocked}
				onCheckedChange={(checked) => void changeSelection(visibleServers.map((group) => group.name), checked === true, visibleShared)} />
			<h3 id={id}><label className="tool-name" htmlFor={`${id}-toggle`} data-disabled={blocked || undefined}>MCP 服务工具</label></h3>
			{query && <span className="mcp-selection-scope">仅匹配项</span>}
		</div>
		<Feedback compact message={error} tone="error" />
		<div className="mcp-selection-body">
			{[...servers.values()].map((group) => <McpToolGroup key={group.name} group={group} query={query} changeTool={changeTool} disabled={blocked} change={changeSelection} />)}
			{visibleShared.length > 0 && <div className="mcp-shared-tools"><h4>共享资源</h4>
				{visibleShared.map((tool) => <ToolChoice key={tool.name} tool={tool} change={changeTool} disabled={blocked} />)}
			</div>}
		</div>
	</section>;
}

function McpToolGroup({ group, query, changeTool, disabled, change }: {
	group: McpGroup; query: string; changeTool: ChangeTool; disabled: boolean;
	change(names: string[], enabled: boolean): void;
}) {
	const id = useId();
	const { name, visible, enabled, exposure, selected, total } = group;
	const [expanded, setExpanded] = useState(false);
	const [search, setSearch] = useState({ query, expanded: true });
	// 搜索临时展开匹配服务，清空后恢复搜索前的折叠状态。
	if (search.query !== query) setSearch({ query, expanded: true });
	const open = query ? search.expanded : expanded;
	return <Collapsible className="mcp-tool-group" hidden={visible.length === 0}
		open={open}
		onOpenChange={(expanded) => { if (query) setSearch({ query, expanded }); else setExpanded(expanded); }}>
		<div className="mcp-tool-group-row">
			<Checkbox id={id} aria-label={`${name} 服务工具`} checked={enabled} disabled={disabled}
				onCheckedChange={(checked) => void change([name], checked === true)} />
			<div className="mcp-tool-group-heading">
				<label className="tool-name" htmlFor={id} data-disabled={disabled || undefined}><strong>{name}</strong></label>
				<span className="mcp-tool-group-mode">{exposure === "mixed" ? "混合" : <McpExposureLabel exposure={exposure} />}</span>
				<span className="mcp-tool-group-count">{enabled ? `${selected}/${total} 已启用` : "本会话已关闭"}</span>
			</div>
			<CollapsibleTrigger className="mcp-tool-group-trigger" aria-label={`${open ? "收起" : "展开"} ${name}`}>
				<ChevronRight className="mcp-tool-group-chevron" aria-hidden="true" />
			</CollapsibleTrigger>
		</div>
		<CollapsibleContent lazy><div className="tool-selection-children mcp-tool-group-tools">
			{visible.map((tool) => <ToolChoice key={tool.name} tool={tool} change={changeTool} disabled={disabled} showExposure={exposure === "mixed"} />)}
		</div></CollapsibleContent>
	</Collapsible>;
}

function ToolChoice({ tool, change, disabled, nested = false, showExposure = false }: { tool: Tool; change: ChangeTool; disabled: boolean; nested?: boolean; showExposure?: boolean }) {
	const id = useId();
	const name = tool.mcpServer?.tool ?? tool.name;
	const alwaysCallable = nested && (tool.exposure === "codemode" || tool.exposure === "deferred");
	const locked = disabled || !isEditableTool(tool) || alwaysCallable;
	return <motion.div className="list-row" layout="position" layoutId={tool.name} transition={settle}>
		<Checkbox id={id} aria-label={tool.name}
			checked={alwaysCallable ? tool.callable : tool.enabled} disabled={locked}
			onCheckedChange={(checked) => change(tool.name, checked === true)} />
		<div className="tool-choice-details">
			<div className="tool-choice-heading">
				<label className="tool-name" htmlFor={id} data-disabled={locked || undefined}><strong>{name}</strong></label>
				{(alwaysCallable || tool.name === "tool_search") && <small className="tool-callable-state">自动</small>}
			</div>
			{showExposure && tool.mcpServer && <small className="tool-choice-exposure"><McpExposureLabel exposure={tool.mcpServer.exposure} /></small>}
			<ToolDescription name={tool.name} description={tool.description} />
		</div>
	</motion.div>;
}

function ToolDescription({ name, description }: { name: string; description: string }) {
	const id = useId();
	const [height, setHeight] = useState(0);
	const [expanded, setExpanded] = useState(false);
	// 全文始终占满整行，折叠时仍可测量，无需额外的隐藏副本。
	const measure = useCallback((element: HTMLSpanElement | null) => {
		if (element) return resize(element, (_, { height }) => {
			setHeight(height > parseFloat(getComputedStyle(element).lineHeight) * 1.5 ? height : 0);
		});
	}, []);
	const multiline = height > 0;
	const open = multiline && expanded;
	return <small className="tool-description" data-expanded={open} style={{ height: open ? `calc(${height}px + 1lh)` : "1lh" }}>
		<span className="tool-description-preview" inert={open} aria-hidden={open}>{description}</span>
		<span ref={measure} id={id} className="tool-description-full" inert={!open} aria-hidden={!open}>{description}</span>
		{multiline && <button type="button" className="tool-description-toggle" aria-expanded={open} aria-controls={id}
			aria-label={`${open ? "收起" : "展开"} ${name} 的描述`} onClick={() => setExpanded(!open)}>
			{open ? "收起" : "展开"}<ChevronDown aria-hidden="true" />
		</button>}
	</small>;
}
