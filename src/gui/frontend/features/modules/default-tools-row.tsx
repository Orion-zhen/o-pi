import { isToolModifier, resolveToolDefaults, savedToolEntries, toolEntries } from "../../../../harness/tools/defaults/entries.ts";
import { isEditableTool } from "../../../../harness/tools/defaults/types.ts";
import type { SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import { SettingsRow } from "@/forms/settings-controls.tsx";
import { SettingsToolField } from "@/forms/tool-field.tsx";

export function DefaultToolsRow({ label, tools, disabled, value, defaultValue, change }: {
	label: string; tools: SessionSnapshot["tools"]; disabled: boolean; value: unknown; defaultValue: unknown; change: (value: string[] | undefined) => void;
}) {
	const base = toolEntries(defaultValue);
	const entries = toolEntries(value);
	if (!base || !entries) throw new Error("缺少默认工具列表");
	const selected = resolveToolDefaults(base, entries).filter(name => name !== "tool_search");
	const toggle = (name: string, enabled: boolean) => {
		// 纯增减配置继续继承随包预设，移除最后一项时恢复继承而非清空工具。
		if (entries.length && entries.every(isToolModifier)) {
			const next = entries.filter(entry => entry.slice(1) !== name);
			if (enabled !== base.includes(name)) next.push(`${enabled ? "+" : "-"}${name}`);
			change(next.length ? next : undefined);
		} else {
			change(savedToolEntries(enabled ? [...selected, name] : selected.filter(item => item !== name), entries));
		}
	};
	return <SettingsRow label={label} layout="wide" disabled={disabled} reset={{ value, defaultValue, apply: () => change(undefined) }}>
		<SettingsToolField label={label} tools={tools.filter(tool => !tool.mcp && isEditableTool(tool))} value={selected} disabled={disabled} toggle={toggle} />
	</SettingsRow>;
}
