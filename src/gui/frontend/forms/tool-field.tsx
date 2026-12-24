import { useState } from "react";
import { AnimatePresence } from "motion/react";
import { Search } from "lucide-react";
import { ChevronUp, Pencil } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { SessionSnapshot } from "../../../protocol/session-snapshot.ts";
import { toolDisplay } from "@/features/chat/tools/tool-display.tsx";
import { Checkbox } from "@/ui/controls/checkbox.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Crossfade, Fade, ListItem } from "@/ui/motion/animated.tsx";
import { SearchInput } from "@/ui/controls/search-input.tsx";

function ToolName({ name }: { name: string }) {
	const Icon = toolDisplay(name).icon;
	return <span className="settings-tool-name"><Icon aria-hidden="true" /><span>{name}</span></span>;
}

export function SettingsToolField({ label, tools, value, disabled, change }: {
	label: string; tools: SessionSnapshot["tools"]; value: string[]; disabled: boolean; change: (tools: string[]) => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const [filter, setFilter] = useState("");
	const available = new Map(tools.map(tool => [tool.name, tool.description]));
	const query = filter.trim().toLowerCase();
	const options = [...new Set([...available.keys(), ...value])].filter(name => `${name} ${available.get(name) ?? ""}`.toLowerCase().includes(query));
	return <Collapsible className="settings-list-field" open={expanded} onOpenChange={setExpanded}>
		<div className="settings-tool-summary">
			<AnimatePresence initial={false} mode="popLayout">
				{expanded ? <Fade key="search">
					<SearchInput icon={Search} aria-label="筛选工具" placeholder="筛选工具" value={filter} onValueChange={setFilter} />
				</Fade> : <Fade key="preview">
					<ul className="settings-tool-names"><AnimatePresence initial={false} mode="popLayout">
						{value.map(name => <ListItem key={name}><ToolName name={name} /></ListItem>)}
						{!value.length && <ListItem key="" className="settings-description">不启用工具</ListItem>}
					</AnimatePresence></ul>
				</Fade>}
			</AnimatePresence>
			<div className="settings-tool-actions">
				<span className="settings-list-count"><Crossfade value={`${value.length} 项`} /></span>
				<CollapsibleTrigger asChild><IconButton size="icon-sm" label={`${expanded ? "收起" : "编辑"}${label}`}>
					<MorphIcon icon={expanded ? ChevronUp : Pencil} spring="smooth" size="1em" />
				</IconButton></CollapsibleTrigger>
			</div>
		</div>
		<CollapsibleContent lazy>
			<ul className="settings-tool-options"><AnimatePresence initial={false} mode="popLayout">
				{options.map(name => <ListItem key={name} layoutDependency={query}><label title={available.get(name)}>
					<ToolName name={name} />
					<Checkbox aria-label={name} disabled={disabled} checked={value.includes(name)} onCheckedChange={on =>
						change(on === true ? [...value, name] : value.filter(item => item !== name))} />
					{!available.has(name) && <span className="settings-description">当前不可用</span>}
				</label></ListItem>)}
				{!options.length && <ListItem key="" layoutDependency={query} className="settings-empty">{query ? "没有匹配的工具" : "当前没有可用工具"}</ListItem>}
			</AnimatePresence></ul>
		</CollapsibleContent>
	</Collapsible>;
}
