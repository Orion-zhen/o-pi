import { useState } from "react";
import { AnimatePresence } from "motion/react";
import { Search } from "lucide-react";
import { ChevronUp, Pencil } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { SessionSnapshot } from "../../../protocol/session-snapshot.ts";
import { Button } from "@/ui/button.tsx";
import { Checkbox } from "@/ui/checkbox.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { Crossfade, ListItem } from "@/ui/motion/animated.tsx";
import { SearchInput } from "@/ui/search-input.tsx";

export function SettingsToolField({ label, tools, value, disabled, toggle }: {
	label: string; tools: SessionSnapshot["tools"]; value: string[]; disabled: boolean; toggle: (name: string, enabled: boolean) => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const [filter, setFilter] = useState("");
	const available = new Map(tools.map(tool => [tool.name, tool.description]));
	const query = filter.trim().toLowerCase();
	const options = [...new Set([...available.keys(), ...value])].filter(name => `${name} ${available.get(name) ?? ""}`.toLowerCase().includes(query));
	const preview = value.join(" · ");
	return <Collapsible className="settings-list-field" open={expanded} onOpenChange={setExpanded}>
		<div className="settings-list-summary">
			<Crossfade value={preview}>
				{value.length ? <><span className="settings-list-preview">{preview}</span><span className="settings-list-count">{value.length} 项</span></>
					: <span className="settings-description">不启用工具</span>}
			</Crossfade>
			<CollapsibleTrigger asChild><Button variant="ghost" size="sm" aria-label={`${expanded ? "收起" : "编辑"}${label}`}>
				<MorphIcon icon={expanded ? ChevronUp : Pencil} spring="smooth" size="1em" /><Crossfade value={expanded ? "收起" : "编辑"} />
			</Button></CollapsibleTrigger>
		</div>
		<CollapsibleContent lazy><div className="settings-list-editor">
			<SearchInput icon={Search} aria-label="筛选工具" placeholder="筛选工具" value={filter} onValueChange={setFilter} />
			<ul className="settings-tool-options"><AnimatePresence initial={false} mode="popLayout">
				{options.map(name => <ListItem key={name}><label title={available.get(name)}>
					<Checkbox aria-label={name} disabled={disabled} checked={value.includes(name)} onCheckedChange={on => toggle(name, on === true)} />
					<code>{name}</code>{!available.has(name) && <span className="settings-description">当前不可用</span>}
				</label></ListItem>)}
				{!options.length && <ListItem key="" className="settings-empty">{query ? "没有匹配的工具" : "当前没有可用工具"}</ListItem>}
			</AnimatePresence></ul>
		</div></CollapsibleContent>
	</Collapsible>;
}
