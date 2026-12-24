import { ReorderButtons } from "@/forms/reorder-buttons.tsx";
import { useEffect, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/floating/popover.tsx";
import { FontInput } from "./font-input.tsx";
import { genericFamilies } from "./use-preferences.ts";
import type { LocalFonts } from "./use-local-fonts.ts";

type Props = {
	kind: "ui" | "code"; label: string; value: string[]; disabled: boolean; local: LocalFonts;
	onChange: (value: string[]) => void;
};

export function FontPicker(props: Props) {
	const { label } = props;
	const summary = props.value.length > 0 ? props.value.join(", ") : "系统默认";
	return <Popover>
		<PopoverTrigger asChild><Button variant="outline" className="font-trigger" aria-label={label} disabled={props.disabled}>
			<span>{summary}</span><ChevronDown />
		</Button></PopoverTrigger>
		<PopoverContent className="settings-popover font-picker" align="end" aria-label={`${label}链`} onEscapeKeyDown={(event) => {
			// Radix 在捕获阶段关闭浮层，先让输入框消费补全和草稿的 Escape。
			if (event.target instanceof Element && event.target.closest('[data-font-escape="true"]')) event.preventDefault();
		}}>
			<FontChainEditor {...props} />
		</PopoverContent>
	</Popover>;
}

function FontChainEditor({ kind, label, value, disabled, local, onChange }: Props) {
	const [editing, setEditing] = useState<string>();
	useEffect(() => { if (editing && !value.includes(editing)) setEditing(undefined); }, [value, editing]);
	return <>
		<header><strong>{label}</strong></header>
		<div className="font-local-controls">
			<Button variant="outline" size="sm" disabled={!local.supported || local.loading} onClick={() => void local.load()}>
				{local.loading ? "正在读取字体…" : local.fonts ? "刷新本机字体" : "读取本机字体"}
			</Button>
		</div>
		<Feedback message={!local.supported ? "无法读取本机字体" : ""} />
		<Feedback compact message={local.error} tone="error" />
		<ol className="font-chain" aria-label="字体优先顺序">
			{value.map((font, index) => <li key={font}>
				{editing === font ? <FontInput kind={kind} label={label} fonts={local.fonts} selected={value.toSpliced(index, 1)}
					disabled={disabled} initial={font} cancel={() => setEditing(undefined)} commit={(next) => {
						if (next !== font) onChange(value.with(index, next));
						setEditing(undefined);
					}} /> : <>
					<span className="font-chain-index" aria-hidden="true">{index + 1}</span>
					<button type="button" className="font-chain-name" aria-label={`修改字体 ${font}`} disabled={disabled} onClick={() => setEditing(font)}>
						<span>{font}</span>
						{local.fonts && local.fonts.length > 0 && !genericFamilies.has(font.toLowerCase()) && !local.fonts.some((family) => family.toLowerCase() === font.toLowerCase())
							&& <small>本机列表未找到</small>}
					</button>
					<ReorderButtons label={font} items={value} index={index} disabled={disabled} change={onChange} />
					<IconButton size="icon-sm" label={`删除 ${font}`} tooltip="删除字体" disabled={disabled} onClick={() => onChange(value.toSpliced(index, 1))}><X /></IconButton>
				</>}
			</li>)}
		</ol>
		{!editing && <FontInput kind={kind} label={label} fonts={local.fonts} selected={value} disabled={disabled} commit={(font) => onChange([...value, font])} />}
	</>;
}
