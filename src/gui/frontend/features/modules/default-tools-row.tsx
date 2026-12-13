import { manualToolNames, toolEntries } from "../../../../harness/tools/defaults/entries.ts";
import { isEditableTool } from "../../../../harness/tools/defaults/types.ts";
import type { SessionSnapshot } from "../../../../protocol/session-snapshot.ts";
import { SettingsRow } from "@/forms/settings-controls.tsx";
import { SettingsToolField } from "@/forms/tool-field.tsx";

export function DefaultToolsRow({ label, tools, disabled, value, defaultValue, change }: {
	label: string; tools: SessionSnapshot["tools"]; disabled: boolean; value: unknown; defaultValue: unknown; change: (value: string[] | undefined) => void;
}) {
	const entries = toolEntries(value);
	if (!entries) throw new Error("缺少默认工具列表");
	const selected = manualToolNames(entries);
	const toggle = (name: string, enabled: boolean) => {
		change(enabled ? [...selected, name] : selected.filter(item => item !== name));
	};
	return <SettingsRow label={label} layout="wide" disabled={disabled} reset={{ value, defaultValue, apply: () => change(undefined) }}>
		<SettingsToolField label={label} tools={tools.filter(tool => !tool.mcp && isEditableTool(tool))} value={selected} disabled={disabled} toggle={toggle} />
	</SettingsRow>;
}
