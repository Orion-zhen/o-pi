import { ReorderButtons } from "@/forms/reorder-buttons.tsx";
import { useState, type ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import type { ModuleConfigChoice } from "./module-schema.ts";
import { validSearchProviderGroups } from "../../../../harness/tools/web/search-providers/groups.ts";
import { invalidSearchGroups } from "./module-draft.ts";
import { searchGroupPaths } from "./module-fields.ts";
import { SettingsExpandButton } from "@/forms/settings-controls.tsx";
import { ListItem } from "@/ui/motion/animated.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";
import { Switch } from "@/ui/controls/switch.tsx";
import { ExternalLink } from "@/ui/content/external-link.tsx";
import "./search-provider-settings.css";

const providerWebsites: Readonly<Record<string, string | undefined>> = {
	brave_api: "https://brave.com/search/api/",
	exa_api: "https://exa.ai",
	exa_mcp: "https://exa.ai",
	tavily: "https://tavily.com",
	tinyfish: "https://tinyfish.ai",
	anysearch: "https://anysearch.com",
};

type RenderDetails = (prefix: string) => ReactNode;

function ProviderDetails({ prefix, renderDetails }: { prefix: string; renderDetails: RenderDetails }) {
	return <div className="search-provider-details">{renderDetails(prefix)}</div>;
}

export function SearchProviderSettings({ choices, valueAt, defaultAt, change, changeGroups, disabled, renderDetails }: {
	choices: readonly ModuleConfigChoice[] | undefined;
	valueAt: (path: string) => unknown;
	defaultAt: (path: string) => unknown;
	change: (path: string, value: unknown) => void;
	changeGroups: (changes: Record<string, unknown>) => void;
	disabled: boolean;
	renderDetails: RenderDetails;
}) {
	const [expanded, setExpanded] = useState<string>();
	const [path, auxiliaryPath] = searchGroupPaths;
	const primary = readOrder(valueAt(path), choices);
	const auxiliary = readOrder(valueAt(auxiliaryPath), choices);
	if (!primary || !auxiliary || !validSearchProviderGroups({ primary_providers: primary.ids, auxiliary_providers: auxiliary.ids })) {
		return <Feedback message={invalidSearchGroups} tone="error" />;
	}
	const groups = [
		{ path, label: "主搜索引擎", order: primary, otherPath: auxiliaryPath, other: auxiliary, target: "辅助" },
		{ path: auxiliaryPath, label: "辅助搜索引擎", order: auxiliary, otherPath: path, other: primary, target: "主" },
	];
	return <div className="search-provider-settings">{groups.map((group) => {
		const { ids, items } = group.order;
		return <div key={group.path}>
			<h4>{group.label}</h4>
			<ul className="search-provider-list" aria-label={`${group.label}顺序`}>
				{items.map(({ value: provider, label }, index) => {
					const prefix = `websearch.${provider}`;
					const enabledPath = `${prefix}.enabled`;
					const enabled = valueAt(enabledPath);
					const open = expanded === provider;
					const website = providerWebsites[provider];
					return <ListItem key={provider} className="search-provider-row" initial={false}>
						<Collapsible open={open} onOpenChange={(next) => setExpanded(next ? provider : undefined)}>
							<div className="search-provider-heading">
								<div className="search-provider-label">
									<div className="search-provider-title">
										<CollapsibleTrigger asChild><button type="button" className="search-provider-name" aria-label={`编辑 ${label}`}>{label}</button></CollapsibleTrigger>
										{enabled !== defaultAt(enabledPath) && <IconButton label={`重置${label}`} tooltip="恢复默认" size="icon-sm" disabled={disabled}
											onClick={() => change(enabledPath, undefined)}><RotateCcw /></IconButton>}
									</div>
									{website && <ExternalLink href={website} className="search-provider-website">{website}</ExternalLink>}
								</div>
								<div className="search-provider-actions">
									<Button variant="ghost" size="sm" aria-label={`设为${group.target}引擎 ${label}`} disabled={disabled} onClick={() => changeGroups({
										[group.path]: ids.toSpliced(index, 1),
										[group.otherPath]: [...group.other.ids, provider],
									})}>{`设为${group.target}引擎`}</Button>
									<ReorderButtons label={label} items={ids} index={index} disabled={disabled} change={(next) => change(group.path, next)} />
									<Switch aria-label={label} checked={enabled === true} disabled={disabled} onCheckedChange={(checked) => change(enabledPath, checked)} />
									<SettingsExpandButton open={open} label={label} />
								</div>
							</div>
							<CollapsibleContent lazy><ProviderDetails prefix={prefix} renderDetails={renderDetails} /></CollapsibleContent>
						</Collapsible>
					</ListItem>;
				})}
			</ul>
			<div className="sr-only" role="status">{`${group.label}顺序：${items.map((choice) => choice.label).join("、")}`}</div>
		</div>;
	})}</div>;
}

function readOrder(value: unknown, choices: readonly ModuleConfigChoice[] | undefined) {
	if (!choices || !Array.isArray(value)) return;
	const items = value.map((id: unknown) => choices.find(choice => choice.value === id));
	if (items.every(choice => choice !== undefined)) return { items, ids: items.map(choice => choice.value) };
}
