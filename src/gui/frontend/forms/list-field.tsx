import { useRef, useState } from "react";
import { ChevronUp, Pencil, Plus } from "lucide";
import { MorphIcon } from "morphicons/react";
import { Button } from "@/ui/controls/button.tsx";
import { equalConfigValues } from "../../../harness/config/values.ts";
import { Textarea } from "@/ui/controls/input.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";

export function SettingsListField({ label, value, disabled, change }: {
	label: string; value: readonly string[]; disabled: boolean; change: (value: string[]) => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const input = useRef<HTMLTextAreaElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const text = value.join("\n");
	const entries = text.split("\n").map((line) => line.trim()).filter(Boolean);
	const action = expanded ? "收起" : entries.length ? "编辑" : "添加";
	return <Collapsible className="settings-list-field" open={expanded} onOpenChange={setExpanded}>
		<div className="settings-list-summary">
			{entries.length ? <>
				<span className="settings-list-preview">{entries.join(" · ")}</span>
				<span className="settings-list-count">{entries.length} 项</span>
			</> : <span className="settings-description">未配置</span>}
			<CollapsibleTrigger asChild><Button ref={trigger} variant="ghost" size="sm" aria-label={`${action}${label}`} disabled={disabled}>
				<MorphIcon icon={expanded ? ChevronUp : entries.length ? Pencil : Plus} spring="smooth" size="1em" />{action}
			</Button></CollapsibleTrigger>
		</div>
		<CollapsibleContent lazy onTransitionEnd={(event) => {
			if (expanded && event.propertyName === "grid-template-rows" && document.activeElement === trigger.current) input.current?.focus();
		}}><div className="settings-list-editor">
			<Textarea ref={input} aria-label={label} placeholder="每行一项" value={text} disabled={disabled}
				onChange={(event) => change(event.target.value === "" ? [] : event.target.value.split("\n"))}
				onBlur={() => { if (!equalConfigValues(entries, value)) change(entries); }} />
		</div></CollapsibleContent>
	</Collapsible>;
}
