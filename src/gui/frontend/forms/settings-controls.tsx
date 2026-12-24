import type { ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { ChevronRight, RotateCcw } from "lucide-react";
import { Code, List } from "lucide";
import { MorphIcon } from "morphicons/react";
import { RadioOptions } from "@/ui/controls/radio-group.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/controls/select.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Disclosure } from "@/ui/layout/disclosure.tsx";
import { CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { TextMorph } from "@/ui/motion/text-morph.tsx";
import { InlineFade, Reveal } from "@/ui/motion/animated.tsx";
import { equalConfigValues } from "../../../harness/config/values.ts";
import "./settings.css";

export function SettingsHeading({ title, children }: { title: string; children?: ReactNode }) {
	return <header className="settings-section-heading"><h2>{title}</h2>
		{children && <div className="settings-heading-actions">{children}</div>}
	</header>;
}

export function SettingsSection({ title, actions, children, source = false }: { title: string; actions?: ReactNode; children: ReactNode; source?: boolean }) {
	return <section className={`settings-section${source ? " settings-section-source" : ""}`} aria-label={title}>
		<header className="settings-group-heading"><h3>{title}</h3>{actions && <div className="settings-heading-actions">{actions}</div>}</header>
		<div className="settings-section-body">{children}</div>
	</section>;
}

export function SettingsDisclosure({ title, children, lazy }: { title: string; children: ReactNode; lazy?: boolean }) {
	return <Disclosure className="settings-disclosure" summary={title} lazy={lazy}>
		<div className="settings-disclosure-body">{children}</div>
	</Disclosure>;
}

export function SettingsExpandButton({ open, label, kind = "" }: { open: boolean; label: string; kind?: string }) {
	return <CollapsibleTrigger className="disclosure-trigger" asChild>
		<Button variant="ghost" size="icon-sm" aria-label={`${open ? "收起" : "展开"}${kind} ${label}`}>
			<ChevronRight className="disclosure-chevron" />
		</Button>
	</CollapsibleTrigger>;
}

export function SettingsSourceButton({ file, source = false, disabled, onClick }: {
	file: string; source?: boolean; disabled?: boolean; onClick: (() => void) | undefined;
}) {
	return <Hint content={source ? "表单编辑" : file}>
		<Button variant="ghost" size="sm" disabled={disabled || onClick === undefined} onClick={onClick}>
			<MorphIcon icon={source ? List : Code} spring="smooth" size="1em" />
			{source ? "表单" : <code className="settings-filename">{file.split(/[\\/]/).at(-1)}</code>}
		</Button>
	</Hint>;
}

type Options<T extends string> = readonly (T | { value: T; label: string })[];

export function SettingsSelect({ label, value, options, emptyLabel, disabled, change, display }: {
	label: string; value: string | null; options: Options<string>; disabled: boolean; change: (value: string | null) => void;
	emptyLabel?: string | undefined; display?: string | undefined;
}) {
	return <Select value={value ?? "default"} disabled={disabled} onValueChange={next => change(emptyLabel && next === "default" ? null : next)}>
		<SelectTrigger aria-label={label}><SelectValue>{display ?? value ?? emptyLabel}</SelectValue></SelectTrigger>
		<SelectContent>
			{emptyLabel && <SelectItem value="default">{emptyLabel}</SelectItem>}
			{options.map(option => {
				const { value, label } = typeof option === "string" ? { value: option, label: option } : option;
				return <SelectItem key={value} value={value}>{label}</SelectItem>;
			})}
		</SelectContent>
	</Select>;
}

export function SettingsChoice<T extends string>({ label, value, options, change, disabled }: {
	label: string; value: string; options: Options<T>; change: (value: T) => void; disabled: boolean;
}) {
	return <RadioOptions className="settings-radio-group" optionClassName="settings-radio-option"
		label={label} value={value} options={options} disabled={disabled} change={change} />;
}

export function SettingsFieldError({ message, id }: { message: string | undefined; id?: string }) {
	return <AnimatePresence initial={false} mode="popLayout">
		{message && <InlineFade key={message} id={id} role="alert">{message}</InlineFade>}
	</AnimatePresence>;
}

export function SettingsRow({ label, labelStatus, htmlFor, children, reset, disabled, description, layout = "inline" }: {
	label: string; labelStatus?: ReactNode; htmlFor?: string; children: ReactNode; disabled?: boolean; description?: ReactNode;
	layout?: "inline" | "fluid" | "wide" | "choice";
	reset?: { value: unknown; defaultValue: unknown; apply: () => void };
}) {
	return <div className="preference-row">
		<div className="preference-main" data-layout={layout}>
			<div className="preference-label">
				<label htmlFor={htmlFor}>{label}</label>{labelStatus}
				{reset && !equalConfigValues(reset.value, reset.defaultValue)
					&& <IconButton size="icon-sm" label={`重置${label}`} tooltip="恢复默认" disabled={disabled} onClick={reset.apply}><RotateCcw /></IconButton>}
			</div>
			<div className="preference-control">{children}</div>
		</div>
		<AnimatePresence initial={false}>
			{description && <Reveal><div className="preference-description settings-description">{description}</div></Reveal>}
		</AnimatePresence>
	</div>;
}

export function SettingsActions({ count, saving, disabled, blocked, error, status, save, discard }: {
	count: number; saving: boolean; disabled: boolean; blocked: boolean; error: string; status: string;
	save: () => void; discard: () => void;
}) {
	const message = saving ? "保存中…" : count ? `${count} 个页面未保存` : status;
	return <footer className="settings-actions">
		<AnimatePresence initial={false}>
			{message && <Reveal key="status">
				<div className="settings-action-message settings-save-status" role="status" aria-label={message}><TextMorph>{message}</TextMorph></div>
			</Reveal>}
		</AnimatePresence>
		<div className="settings-action-message"><Feedback compact message={error} tone="error" /></div>
		<div className="settings-action-buttons">
			<Button disabled={disabled || saving || blocked} aria-busy={saving} onClick={save}>保存</Button>
			<Button variant="outline" disabled={saving || count === 0} onClick={discard}>放弃</Button>
		</div>
	</footer>;
}
