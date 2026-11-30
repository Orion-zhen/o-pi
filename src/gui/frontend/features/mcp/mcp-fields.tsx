import { useEffect, useId, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { mcpExposures, type McpIssue } from "../../../shared/config/mcp-validation.ts";
import { IconButton } from "@/ui/icon-button.tsx";
import { Button } from "@/ui/button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { Input } from "@/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group.tsx";
import { Label } from "@/ui/label.tsx";
import { mcpId, type McpPair } from "./mcp-draft.ts";

export const mcpText = (value: unknown): string => typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);

export function McpField({ label, field, issues = [], hint, children, inline = false }: {
	label: string; field?: string; issues?: readonly McpIssue[]; hint?: string; children: ReactNode; inline?: boolean;
}) {
	return <div className={`mcp-field${inline ? " mcp-field-choice" : ""}`}><span className="mcp-field-label">{label}</span>{children}
		{hint && <p className="settings-description">{hint}</p>}
		<Feedback message={issues.filter((issue) => issue.field === field).map((issue) => issue.message).join("\n")} tone="error" />
	</div>;
}

export function McpTextField({ label, value, onChange, secret = false, hint, issues = [], field, placeholder, numeric = false, unit, inline = false }: {
	label: string; value: unknown; onChange: (value: string) => void; secret?: boolean; hint?: string; issues?: readonly McpIssue[];
	field: string; placeholder?: string; numeric?: boolean; unit?: string; inline?: boolean;
}) {
	const id = useId();
	return <div className={`mcp-field${inline ? " mcp-field-inline" : ""}`}><label htmlFor={id}>{label}</label>
		{secret ? <McpSecret id={id} label={label} value={mcpText(value)} change={onChange} />
			: numeric ? <McpNumberInput id={id} label={label} unit={unit} value={value} change={onChange} placeholder={placeholder} invalid={issues.some((issue) => issue.field === field)} />
				: <Input id={id} aria-label={label} value={mcpText(value)} placeholder={placeholder}
					aria-invalid={issues.some((issue) => issue.field === field)} onChange={(event) => onChange(event.target.value)} />}
		<Feedback tone="warning" message={secret && typeof value === "string" && value.startsWith("!") ? "命令取值：连接时执行，编辑时不执行。" : ""} />
		{hint && <p className="settings-description">{hint}</p>}
		<Feedback message={issues.filter((issue) => issue.field === field).map((issue) => issue.message).join("\n")} tone="error" />
	</div>;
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

export function McpSecret({ id, label, value, change }: { id?: string; label: string; value: string; change: (value: string) => void }) {
	const [visible, setVisible] = useState(false);
	return <div className="mcp-secret"><Input id={id} aria-label={label} type={visible ? "text" : "password"} autoComplete="off" spellCheck={false}
		value={value} onChange={(event) => change(event.target.value)} />
		<IconButton label={`${visible ? "隐藏" : "显示"}${label}`} tooltip={visible ? "隐藏" : "显示"} size="icon-sm" onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</IconButton>
	</div>;
}

export function McpChoice<T extends string>({ label, value, options, change, disabled }: {
	label: string; value: string; options: readonly T[]; change: (value: T) => void; disabled: boolean;
}) {
	return <RadioGroup className="settings-radio-group" orientation="horizontal" aria-label={label} value={value} onValueChange={(value) => change(value as T)} disabled={disabled}>
		{options.map((option) => <Label key={option} className="settings-radio-option"><RadioGroupItem value={option} />{option}</Label>)}
	</RadioGroup>;
}

export function McpPairs({ label, rows, change, disabled, kind = "secret", hiddenId }: {
	label: string; rows: readonly McpPair[]; change: (rows: McpPair[]) => void; disabled: boolean; kind?: "secret" | "exposure"; hiddenId?: number | undefined;
}) {
	const update = (id: number, patch: Partial<McpPair>) => change(rows.map((row) => row.id === id ? { ...row, ...patch } : row));
	const move = (row: McpPair, index: number, delta: number) => {
		const next = [...rows];
		next.splice(index, 1);
		next.splice(index + delta, 0, row);
		change(next);
	};
	return <div className="mcp-pairs">
		<AnimatePresence initial={false}>{rows.filter((row) => row.id !== hiddenId).map((row, index) => <Reveal key={row.id}><div className="mcp-pair">
			<Input aria-label={`${label}名称 ${index + 1}`} placeholder={kind === "exposure" ? "工具名称或 get_*" : "名称"} value={row.key} onChange={(event) => update(row.id, { key: event.target.value })} />
			{kind === "exposure" ? <>
				<McpChoice label={`${label}方式 ${index + 1}`} value={row.value === "codemode-deferred" ? "codemode" : mcpText(row.value)} options={mcpExposures} disabled={disabled} change={(value) => update(row.id, { value })} />
				<Feedback message={row.value !== "codemode-deferred" && !mcpExposures.some((option) => option === row.value) ? `无效值：${mcpText(row.value) || "空"}` : ""} tone="error" />
			</> : <McpSecret label={`${label}值 ${index + 1}`} value={mcpText(row.value)} change={(value) => update(row.id, { value })} />}
			<div className="mcp-row-actions">
				{kind === "exposure" && <><IconButton size="icon-sm" label={`上移规则 ${index + 1}`} tooltip="上移规则" disabled={index === 0} onClick={() => move(row, index, -1)}><ArrowUp /></IconButton>
					<IconButton size="icon-sm" label={`下移规则 ${index + 1}`} tooltip="下移规则" disabled={index === rows.length - 1} onClick={() => move(row, index, 1)}><ArrowDown /></IconButton></>}
				<IconButton size="icon-sm" label={`删除${label} ${index + 1}`} tooltip="删除条目" onClick={() => change(rows.filter(({ id }) => id !== row.id))}><Trash2 /></IconButton>
			</div>
			<Feedback tone="warning" message={typeof row.value === "string" && row.value.startsWith("!") ? "命令取值：连接时执行，编辑时不执行。" : ""} />
		</div></Reveal>)}</AnimatePresence>
		<Button variant="outline" size="sm" className="mcp-add-row" onClick={() => change([...rows, { id: mcpId(), key: "", value: kind === "exposure" ? mcpExposures[0] : "" }])}><Plus />添加{label}</Button>
	</div>;
}
