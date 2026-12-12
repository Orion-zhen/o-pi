import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { LoaderCircle, Save } from "lucide";
import { MorphIcon } from "morphicons/react";
import { LayoutGroup, motion } from "motion/react";
import type { GuiSnapshot } from "../../../../shared/protocol/state.ts";
import { isEditableTool, TOOL_PRESETS, type ToolPreset } from "../../../../../harness/tools/defaults/types.ts";
import type { McpExposure } from "../../../../../harness/tools/mcp/types.ts";
import type { Send } from "@/connection/connection.ts";
import type { GuiAction } from "../../../../shared/protocol/actions.ts";
import { useOperation } from "@/connection/use-operation.ts";
import { Button } from "@/ui/button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { Checkbox } from "@/ui/checkbox.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group.tsx";
import { SearchInput } from "@/ui/search-input.tsx";
import { settle } from "@/ui/motion/transitions.ts";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { McpExposureLabel } from "@/features/mcp/mcp-exposure.tsx";
import { isRemoteLocation } from "../../../../../harness/workspace/remote/connections/target.ts";

type Tool = GuiSnapshot["tools"][number];
type McpGroup = { name: string; enabled: boolean; exposure: McpExposure | "mixed"; tools: Tool[] };
type ChangeTool = (name: string, enabled: boolean) => void;
const presetLabels: Record<ToolPreset, string> = {
	vanilla: "Vanilla", "web-chat": "Web Chat", offline: "Offline", "no-tools": "No Tools",
};

export function ToolSelection({ snapshot, send, disabled: blocked }: { snapshot: Pick<GuiSnapshot, "cwd" | "tools" | "modelTools" | "toolDefaultsChanged" | "toolPreset">; send: Send; disabled: boolean }) {
	const remote = isRemoteLocation(snapshot.cwd);
	const groupId = useId();
	const presetHighlightId = useId();
	const [filter, setFilter] = useState("");
	const [saved, setSaved] = useState(false);
	const operation = useOperation((action: Extract<GuiAction, { action: "tool" | "toolPreset" | "persistTools" }>) => send(action), (_, action) => {
		if (action.action === "persistTools") setSaved(true);
	});
	const { run, error } = operation;
	const changeTool: ChangeTool = (name, enabled) => run({ action: "tool", name, enabled });
	const pending = operation.state.state === "pending" ? operation.state.args[0].action : null;
	const saving = pending === "persistTools";
	const applying = pending === "toolPreset";
	const disabled = blocked || operation.pending;
	const applyPreset = (preset: ToolPreset) => run({ action: "toolPreset", preset });
	const persist = () => { setSaved(false); run({ action: "persistTools" }); };
	const query = filter.trim().toLocaleLowerCase();
	const matches = new Set(snapshot.tools.filter((tool) =>
		`${tool.name} ${tool.description} ${tool.mcpServer?.name ?? ""} ${tool.mcpServer?.tool ?? ""}`.toLocaleLowerCase().includes(query),
	).map((tool) => tool.name));
	const builtin = snapshot.tools.filter((tool) => !tool.mcp);
	const mcp = snapshot.tools.filter((tool) => tool.mcp);
	const codemode = builtin.find((tool) => tool.name === "codemode");
	const enabled = snapshot.modelTools.includes("codemode");
	const children = builtin.filter((tool) => tool.exposure !== "model-only" && matches.has(tool.name));
	const peers = builtin.filter((tool) => matches.has(tool.name) && tool.name !== "codemode" && (!enabled || (tool.exposure === "model-only" && tool.name !== "tool_search")));
	const showCodemode = codemode && (matches.has(codemode.name) || (enabled && children.length > 0));
	const hasResults = showCodemode || (enabled && children.length > 0) || peers.length > 0 || mcp.some((tool) => matches.has(tool.name));
	return <LayoutGroup id={groupId}><div className="tool-selection">
		<div className="tool-selection-toolbar">
			<div className="tool-selection-search">
				<SearchInput icon={Search} aria-label="筛选工具" placeholder="筛选工具或 MCP 服务" value={filter} onValueChange={setFilter} />
			</div>
			{snapshot.toolDefaultsChanged !== null && <Button title={remote ? "保存为远端项目默认" : "保存为用户默认"} disabled={disabled || !snapshot.toolDefaultsChanged} aria-busy={saving} onClick={() => void persist()}>
				<MorphIcon icon={saving ? LoaderCircle : Save} spring="smooth" size="1em" className={saving ? "animate-spin" : undefined} />{remote ? "保存项目默认" : "保存默认"}
			</Button>}
		</div>
		<Feedback compact message={error} tone="error" />
		<Feedback message={saved && snapshot.toolDefaultsChanged === false ? "已保存默认工具" : ""} tone="success" />
		<ToggleGroup className="tool-selection-presets" type="single" size="sm" value={snapshot.toolPreset ?? ""}
			disabled={disabled} aria-label="内置工具预设" aria-busy={applying}
			onValueChange={(value) => {
				const preset = TOOL_PRESETS.find((preset) => preset === value);
				if (preset) void applyPreset(preset);
			}}>
			{TOOL_PRESETS.map((preset) => <ToggleGroupItem key={preset} value={preset} className="animated-background-target">
				<AnimatedBackground active={snapshot.toolPreset === preset} layoutId={presetHighlightId} />
				{presetLabels[preset]}
			</ToggleGroupItem>)}
		</ToggleGroup>
		{!hasResults && <p className="tool-selection-empty" role="status">没有匹配的工具</p>}
		{showCodemode && <ToolChoice tool={codemode} change={changeTool} disabled={disabled} nested={false} />}
		{enabled && children.length > 0 && <div className="tool-selection-children">
			{children.map((tool) => <ToolChoice key={tool.name} tool={tool} change={changeTool} disabled={disabled} nested />)}
		</div>}
		{peers.map((tool) => <ToolChoice key={tool.name} tool={tool} change={changeTool} disabled={disabled} nested={false} />)}
		{mcp.length > 0 && <McpToolSelection tools={mcp} matches={matches} query={query} send={send} disabled={disabled} changeTool={changeTool} />}
	</div></LayoutGroup>;
}

function McpToolSelection({ tools, matches, query, send, disabled, changeTool }: { tools: Tool[]; matches: Set<string>; query: string; send: Send; disabled: boolean; changeTool: ChangeTool }) {
	const id = useId();
	const servers = new Map<string, McpGroup>();
	const shared: Tool[] = [];
	for (const tool of tools) {
		if (!tool.mcpServer) { shared.push(tool); continue; }
		const { name, exposure } = tool.mcpServer;
		const group = servers.get(name);
		if (group) {
			group.tools.push(tool);
			if (group.exposure !== exposure) group.exposure = "mixed";
		} else servers.set(name, { name, enabled: tool.available, exposure, tools: [tool] });
	}
	const visibleShared = shared.filter((tool) => matches.has(tool.name));
	const visibleServers = [...servers.values()].filter(({ tools }) => tools.some((tool) => matches.has(tool.name)));
	const { run: changeSelection, pending, error } = useOperation(async (names: string[], enabled: boolean, resources: Tool[] = []) => {
		if (names.length > 0) await send({ action: "mcpServers", names, enabled });
		for (const tool of resources) {
			if (tool.enabled !== enabled) await send({ action: "tool", name: tool.name, enabled });
		}
	});
	const blocked = disabled || pending;
	const states = [...visibleServers.map((group) => group.enabled), ...visibleShared.map((tool) => tool.enabled)];
	const checked = states.every(Boolean) ? true : states.some(Boolean) ? "indeterminate" : false;
	return <section className="tool-selection-mcp" aria-labelledby={id} hidden={visibleServers.length === 0 && visibleShared.length === 0}>
		<div className="mcp-selection-heading">
			<Checkbox id={`${id}-toggle`} checked={checked} disabled={blocked}
				onCheckedChange={(checked) => void changeSelection(visibleServers.map((group) => group.name), checked === true, visibleShared)} />
			<h3 id={id}><label className="tool-name" htmlFor={`${id}-toggle`} data-disabled={blocked || undefined}>MCP 服务工具</label></h3>
			{query && <span className="mcp-selection-scope">仅匹配项</span>}
		</div>
		<Feedback compact message={error} tone="error" />
		<div className="mcp-selection-body">
			{[...servers.values()].map((group) => <McpToolGroup key={group.name} group={group} matches={matches} query={query} changeTool={changeTool} disabled={blocked} change={changeSelection} />)}
			{visibleShared.length > 0 && <div className="mcp-shared-tools"><h4>共享资源</h4>
				{visibleShared.map((tool) => <ToolChoice key={tool.name} tool={tool} change={changeTool} disabled={blocked} nested={false} />)}
			</div>}
		</div>
	</section>;
}

function McpToolGroup({ group, matches, query, changeTool, disabled, change }: {
	group: McpGroup; matches: Set<string>; query: string; changeTool: ChangeTool; disabled: boolean;
	change(names: string[], enabled: boolean): void;
}) {
	const id = useId();
	const { name, tools, enabled, exposure } = group;
	const [expanded, setExpanded] = useState(false);
	const [search, setSearch] = useState({ query, expanded: true });
	// 搜索临时展开匹配服务，清空后恢复搜索前的折叠状态。
	if (search.query !== query) setSearch({ query, expanded: true });
	const visible = tools.filter((tool) => matches.has(tool.name));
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
				<span className="mcp-tool-group-count">{enabled ? `${tools.filter((tool) => tool.enabled).length}/${tools.length} 已启用` : "本会话已关闭"}</span>
			</div>
			<CollapsibleTrigger className="mcp-tool-group-trigger" aria-label={`${open ? "收起" : "展开"} ${name}`}>
				<ChevronRight className="mcp-tool-group-chevron" aria-hidden="true" />
			</CollapsibleTrigger>
		</div>
		<CollapsibleContent lazy><div className="tool-selection-children mcp-tool-group-tools">
			{visible.map((tool) => <ToolChoice key={tool.name} tool={tool} change={changeTool} disabled={disabled} nested={false} showExposure={exposure === "mixed"} />)}
		</div></CollapsibleContent>
	</Collapsible>;
}

function ToolChoice({ tool, change, disabled, nested, showExposure = false }: { tool: Tool; change: ChangeTool; disabled: boolean; nested: boolean; showExposure?: boolean }) {
	const id = useId();
	const name = tool.mcpServer?.tool ?? tool.name;
	const alwaysCallable = nested && !tool.mcp && (tool.exposure === "codemode" || tool.exposure === "deferred");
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
	const measureRef = useRef<HTMLSpanElement>(null);
	const [multiline, setMultiline] = useState(false);
	const [height, setHeight] = useState(0);
	const [expanded, setExpanded] = useState(false);
	useLayoutEffect(() => {
		const measure = measureRef.current;
		if (!measure) return;
		const update = () => {
			const height = measure.getBoundingClientRect().height;
			setHeight(height);
			setMultiline(height > parseFloat(getComputedStyle(measure).lineHeight) * 1.5);
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(measure);
		return () => observer.disconnect();
	}, [description]);
	const open = multiline && expanded;
	return <small className="tool-description" data-expanded={open} style={{ height: open ? `calc(${height}px + 1lh)` : "1lh" }}>
		<span className="tool-description-measure" aria-hidden="true"><span ref={measureRef}>{description}</span></span>
		<span className="tool-description-preview" inert={open} aria-hidden={open}><span className="tool-description-text">{description}</span></span>
		{multiline && <span id={id} className="tool-description-full" inert={!open} aria-hidden={!open}><span className="tool-description-text">{description}</span></span>}
		{multiline && <button type="button" className="tool-description-toggle" aria-expanded={open} aria-controls={id}
			aria-label={`${open ? "收起" : "展开"} ${name} 的描述`} onClick={() => setExpanded(!open)}>
			{open ? "收起" : "展开"}<ChevronDown aria-hidden="true" />
		</button>}
	</small>;
}
