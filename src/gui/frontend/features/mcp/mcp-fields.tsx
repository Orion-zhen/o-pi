import { ReorderButtons } from "@/forms/reorder-buttons.tsx";
import { useEffect, useId, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import { Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { MCP_EXPOSURES, resolveExposureAlias } from "../../../../harness/tools/mcp/types.ts";
import { validMcpExposure, type McpIssue } from "../../../../harness/tools/mcp/editor.ts";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { Input } from "@/ui/controls/input.tsx";
import { SettingsChoice } from "@/forms/settings-controls.tsx";
import { mcpId, type McpPair } from "./mcp-draft.ts";

export const mcpText = (value: unknown): string => typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);

type FieldProps = { label: string; field?: string; issues?: readonly McpIssue[]; hint?: string | undefined };

export function McpField({ label, field, issues = [], hint, children, id, inline }: FieldProps & {
	children: ReactNode; id?: string; inline?: boolean | undefined;
}) {
	const layout = inline ? id ? " mcp-field-inline" : " mcp-field-choice" : "";
	return <div className={`mcp-field${layout}`}>
		{id ? <label htmlFor={id}>{label}</label> : <span className="mcp-field-label">{label}</span>}
		{children}
		{hint && <p className="settings-description">{hint}</p>}
		<Feedback message={issues.filter((issue) => issue.field === field).map((issue) => issue.message).join("\n")} tone="error" />
	</div>;
}

export function McpChoice<T extends string>({ value, options, disabled, change, ...field }: FieldProps & {
	value: string; options: readonly T[]; disabled: boolean; change: (value: T) => void;
}) {
	return <McpField {...field} inline>
		<SettingsChoice label={field.label} value={value} options={options} disabled={disabled} change={change} />
	</McpField>;
}

const commandWarning = (value: unknown) => typeof value === "string" && value.startsWith("!") ? "命令取值：连接时执行，编辑时不执行。" : "";

export function McpTextField({ value, onChange, secret, placeholder, numeric, unit, ...props }: FieldProps & {
	field: string; value: unknown; onChange: (value: string) => void; secret?: boolean;
	placeholder?: string; numeric?: boolean; unit?: string; inline?: boolean;
}) {
	const id = useId();
	const { label, field, issues = [] } = props;
	const invalid = issues.some(issue => issue.field === field);
	return <McpField {...props} id={id}>
		{secret ? <McpSecret id={id} label={label} value={mcpText(value)} change={onChange} />
			: numeric ? <McpNumberInput id={id} label={label} unit={unit} value={value} change={onChange} placeholder={placeholder} invalid={invalid} />
				: <Input id={id} aria-label={label} value={mcpText(value)} placeholder={placeholder} aria-invalid={invalid} onChange={(event) => onChange(event.target.value)} />}
		<Feedback tone="warning" message={secret ? commandWarning(value) : ""} />
	</McpField>;
}

function McpNumberInput({ id, label, value, change, placeholder, invalid, unit }: {
	id: string; label: string; value: unknown; change: (value: string) => void; placeholder: string | undefined; invalid: boolean; unit: string | undefined;
}) {
	const [text, setText] = useState(mcpText(value));
	useEffect(() => setText(mcpText(value)), [value]);
	const input = <Input id={id} aria-label={label} aria-description={unit} value={text} inputMode="decimal" placeholder={placeholder} aria-invalid={invalid}
		onChange={(event) => { setText(event.target.value); change(event.target.value); }} />;
	return unit ? <div className="settings-number-control">{input}<span>{unit}</span></div> : input;
}

function McpSecret({ id, label, value, change }: { id?: string; label: string; value: string; change: (value: string) => void }) {
	const [visible, setVisible] = useState(false);
	return <div className="mcp-secret"><Input id={id} aria-label={label} type={visible ? "text" : "password"} autoComplete="off" spellCheck={false}
		value={value} onChange={(event) => change(event.target.value)} />
		<IconButton label={`${visible ? "隐藏" : "显示"}${label}`} tooltip={visible ? "隐藏" : "显示"} size="icon-sm" onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</IconButton>
	</div>;
}

export function McpPairs({ label, rows, change, disabled, kind = "secret", hiddenId }: {
	label: string; rows: readonly McpPair[]; change: (rows: McpPair[]) => void; disabled: boolean; kind?: "secret" | "exposure"; hiddenId?: number | undefined;
}) {
	const update = (id: number, patch: Partial<McpPair>) => change(rows.map((row) => row.id === id ? { ...row, ...patch } : row));
	return <div className="mcp-pairs">
		<AnimatePresence initial={false}>{rows.filter((row) => row.id !== hiddenId).map((row, index) => <Reveal key={row.id}><div className="mcp-pair">
			<Input aria-label={`${label}名称 ${index + 1}`} placeholder={kind === "exposure" ? "工具名称或 get_*" : "名称"} value={row.key} onChange={(event) => update(row.id, { key: event.target.value })} />
			{kind === "exposure" ? <>
				<SettingsChoice label={`${label}方式 ${index + 1}`} value={mcpText(resolveExposureAlias(row.value))} options={MCP_EXPOSURES} disabled={disabled} change={(value) => update(row.id, { value })} />
				<Feedback message={validMcpExposure(row.value) ? "" : `无效值：${mcpText(row.value) || "空"}`} tone="error" />
			</> : <McpSecret label={`${label}值 ${index + 1}`} value={mcpText(row.value)} change={(value) => update(row.id, { value })} />}
			<div className="mcp-row-actions">
				{kind === "exposure" && <ReorderButtons kind="规则" label={String(index + 1)} items={rows} index={index} disabled={disabled} change={change} />}
				<IconButton size="icon-sm" label={`删除${label} ${index + 1}`} tooltip="删除条目" onClick={() => change(rows.filter(({ id }) => id !== row.id))}><Trash2 /></IconButton>
			</div>
			<Feedback tone="warning" message={commandWarning(row.value)} />
		</div></Reveal>)}</AnimatePresence>
		<Button variant="outline" size="sm" className="mcp-add-row" onClick={() => change([...rows, { id: mcpId(), key: "", value: kind === "exposure" ? MCP_EXPOSURES[0] : "" }])}><Plus />添加{label}</Button>
	</div>;
}
