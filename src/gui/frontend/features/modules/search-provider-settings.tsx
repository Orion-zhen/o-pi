import { ReorderButtons } from "@/forms/reorder-buttons.tsx";
import { useState, type ReactNode } from "react";
import { ChevronRight, RotateCcw } from "lucide-react";
import type { ModuleConfigChoice } from "./module-schema.ts";
import { validSearchProviderGroups } from "../../../../harness/tools/web/search-providers/groups.ts";
import { invalidSearchGroups } from "./module-draft.ts";
import { ListItem } from "@/ui/motion/animated.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Button } from "@/ui/button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { Switch } from "@/ui/switch.tsx";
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

export function SearchProviderSettings({ path, choices, valueAt, defaultAt, change, changeGroups, disabled, renderDetails }: {
	path: string;
	choices: readonly ModuleConfigChoice[] | undefined;
	valueAt: (path: string) => unknown;
	defaultAt: (path: string) => unknown;
	change: (path: string, value: unknown) => void;
	changeGroups: (changes: Record<string, unknown>) => void;
	disabled: boolean;
	renderDetails: (prefix: string) => ReactNode;
}) {
	const [expanded, setExpanded] = useState<string>();
	const providersPath = path.slice(0, path.lastIndexOf("."));
	const auxiliaryPath = `${providersPath}.auxiliary_providers`;
	const primary = readOrder(valueAt(path), choices);
	const auxiliary = readOrder(valueAt(auxiliaryPath), choices);
	if (!primary || !auxiliary || !validSearchProviderGroups({
		primary_providers: primary.map(c => c.value), auxiliary_providers: auxiliary.map(c => c.value),
	})) {
		return <Feedback message={invalidSearchGroups} tone="error" />;
	}
	const groups = [
		{ path, label: "主搜索引擎", order: primary, otherPath: auxiliaryPath, other: auxiliary, target: "辅助" },
		{ path: auxiliaryPath, label: "辅助搜索引擎", order: auxiliary, otherPath: path, other: primary, target: "主" },
	];
	return <div className="search-provider-settings">{groups.map((group) => {
		const order = group.order.map((choice) => choice.value);
		return <div key={group.path}>
			<h4>{group.label}</h4>
			<ul className="search-provider-list" aria-label={`${group.label}顺序`}>
				{group.order.map(({ value: provider, label }, index) => {
					const prefix = `${providersPath}.${provider}`;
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
										[group.path]: order.toSpliced(index, 1),
										[group.otherPath]: [...group.other.map((choice) => choice.value), provider],
									})}>{`设为${group.target}引擎`}</Button>
									<ReorderButtons label={label} items={order} index={index} disabled={disabled} change={(next) => change(group.path, next)} />
									<Switch aria-label={label} checked={enabled === true} disabled={disabled} onCheckedChange={(checked) => change(enabledPath, checked)} />
									<CollapsibleTrigger className="disclosure-trigger" asChild><Button variant="ghost" size="icon-sm" aria-label={`${open ? "收起" : "展开"} ${label}`}><ChevronRight className="disclosure-chevron" /></Button></CollapsibleTrigger>
								</div>
							</div>
							<CollapsibleContent lazy><div className="search-provider-details">{renderDetails(prefix)}</div></CollapsibleContent>
						</Collapsible>
					</ListItem>;
				})}
			</ul>
			<div className="sr-only" role="status">{`${group.label}顺序：${group.order.map((choice) => choice.label).join("、")}`}</div>
		</div>;
	})}</div>;
}

function readOrder(value: unknown, choices: readonly ModuleConfigChoice[] | undefined): ModuleConfigChoice[] | undefined {
	if (!choices || !Array.isArray(value)) return undefined;
	const order = value.map((id: unknown) => choices.find((choice) => choice.value === id));
	return order.every((choice): choice is ModuleConfigChoice => choice !== undefined) ? order : undefined;
}
