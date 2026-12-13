import { useId, useState } from "react";
import { AnimatePresence } from "motion/react";
import { Search } from "lucide-react";
import { ChevronUp, Pencil } from "lucide";
import { MorphIcon } from "morphicons/react";
import { resolveModelReference } from "../../../../harness/models/selection/reference.ts";
import type { AgentProfile } from "../../../../harness/context/resources/agent-profile.ts";
import type { SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import { modelKey } from "../../../../client/model-catalog.ts";
import { ModelSelect } from "@/features/models/model-select.tsx";
import { SettingsRow } from "@/forms/settings-controls.tsx";
import { Button } from "@/ui/button.tsx";
import { Checkbox } from "@/ui/checkbox.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { Input, Textarea } from "@/ui/input.tsx";
import { Crossfade, InlineFade, ListItem } from "@/ui/motion/animated.tsx";
import { Switch } from "@/ui/switch.tsx";
import { SearchInput } from "@/ui/search-input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select.tsx";

export type ProfileOptions = Pick<SessionSnapshot, "models" | "tools">;

function FieldError({ message }: { message: string }) {
	return <AnimatePresence initial={false} mode="popLayout">
		{message && <InlineFade key={message} role="alert">{message}</InlineFade>}
	</AnimatePresence>;
}

export function ProfileForm({ fields, models, tools, disabled, change, nameError, autoFocus }: ProfileOptions & {
	fields: AgentProfile; disabled: boolean; change: (fields: AgentProfile) => void; nameError: string; autoFocus: boolean;
}) {
	const id = useId();
	const { model, key, thinking: level, error } = fields.model ? resolveModelReference(fields.model, models) : { key: null };
	const levels = model?.thinking.levels ?? [];
	const updateModel = (value: string | null) => {
		const next = { ...fields };
		if (value) next.model = value;
		else delete next.model;
		change(next);
	};
	const descriptionError = !fields.description.trim();
	return <div className="settings-fields">
		<SettingsRow label="名称" htmlFor={`${id}-name`} layout="fluid" labelStatus={<FieldError message={nameError} />}>
			<Input id={`${id}-name`} autoFocus={autoFocus} disabled={disabled} autoComplete="off" spellCheck={false} value={fields.name}
				aria-invalid={!!nameError} onChange={event => change({ ...fields, name: event.target.value })} />
		</SettingsRow>
		<SettingsRow label="描述" htmlFor={`${id}-description`} layout="fluid" labelStatus={<FieldError message={descriptionError ? "请填写描述" : ""} />}>
			<Input id={`${id}-description`} disabled={disabled} value={fields.description} aria-invalid={descriptionError}
				onChange={event => change({ ...fields, description: event.target.value })} />
		</SettingsRow>
		<SettingsRow label="模型" layout="fluid" description={error && <span className="settings-warning">{error}</span>}>
			<ModelSelect label="模型" emptyLabel="使用默认模型" models={models} value={model ? modelKey(model) : key} disabled={disabled}
				change={choice => updateModel(choice && modelKey(choice))} />
		</SettingsRow>
		<SettingsRow label="思考等级">
			<Select value={level ?? "default"} disabled={disabled || !key || (!levels.length && !level)}
				onValueChange={value => updateModel(value === "default" ? key : `${key}:${value}`)}>
				<SelectTrigger aria-label="思考等级"><SelectValue>{level ?? "使用默认等级"}</SelectValue></SelectTrigger>
				<SelectContent><SelectItem value="default">使用默认等级</SelectItem>
					{levels.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}
				</SelectContent>
			</Select>
		</SettingsRow>
		<SettingsRow label="项目上下文" htmlFor={`${id}-context`}>
			<Switch id={`${id}-context`} checked={fields.projectContext} disabled={disabled}
				onCheckedChange={projectContext => change({ ...fields, projectContext })} />
		</SettingsRow>
		<SettingsRow label="可用工具" layout="wide">
			<ProfileTools tools={tools} value={fields.tools} disabled={disabled} change={tools => change({ ...fields, tools })} />
		</SettingsRow>
		<SettingsRow label="角色指令" layout="wide" htmlFor={`${id}-body`}>
			<Textarea id={`${id}-body`} className="settings-source" disabled={disabled} value={fields.body}
				onChange={event => change({ ...fields, body: event.target.value })} />
		</SettingsRow>
	</div>;
}

function ProfileTools({ tools, value, disabled, change }: Pick<ProfileOptions, "tools"> & {
	value: string[]; disabled: boolean; change: (tools: string[]) => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const [filter, setFilter] = useState("");
	const available = new Map(tools.filter(tool => tool.name !== "subagent" && tool.available).map(tool => [tool.name, tool.description]));
	const query = filter.trim().toLowerCase();
	const options = [...new Set([...available.keys(), ...value])].filter(name => `${name} ${available.get(name) ?? ""}`.toLowerCase().includes(query));
	const preview = value.join(" · ");
	return <Collapsible className="settings-list-field" open={expanded} onOpenChange={setExpanded}>
		<div className="settings-list-summary">
			<Crossfade value={preview}>
				{value.length ? <><span className="settings-list-preview">{preview}</span><span className="settings-list-count">{value.length} 项</span></>
					: <span className="settings-description">不启用工具</span>}
			</Crossfade>
			<CollapsibleTrigger asChild><Button variant="ghost" size="sm" aria-label={expanded ? "收起可用工具" : "编辑可用工具"}>
				<MorphIcon icon={expanded ? ChevronUp : Pencil} spring="smooth" size="1em" /><Crossfade value={expanded ? "收起" : "编辑"} />
			</Button></CollapsibleTrigger>
		</div>
		<CollapsibleContent lazy><div className="settings-list-editor">
			<SearchInput icon={Search} aria-label="筛选工具" placeholder="筛选工具" value={filter} onValueChange={setFilter} />
			<ul className="profile-tools"><AnimatePresence initial={false} mode="popLayout">
				{options.map(name => <ListItem key={name}><label title={available.get(name)}>
					<Checkbox aria-label={name} disabled={disabled} checked={value.includes(name)}
						onCheckedChange={on => change(on ? [...value, name] : value.filter(item => item !== name))} />
					<code>{name}</code>{!available.has(name) && <span className="settings-description">当前不可用</span>}
				</label></ListItem>)}
				{!options.length && <ListItem key="" className="settings-empty">{query ? "没有匹配的工具" : "当前没有可用工具"}</ListItem>}
			</AnimatePresence></ul>
		</div></CollapsibleContent>
	</Collapsible>;
}
