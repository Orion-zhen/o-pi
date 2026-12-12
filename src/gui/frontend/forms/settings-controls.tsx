import type { ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { RotateCcw } from "lucide-react";
import { Code, List } from "lucide";
import { MorphIcon } from "morphicons/react";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group.tsx";
import { Label } from "@/ui/label.tsx";
import { Button } from "@/ui/button.tsx";
import { Feedback } from "@/ui/feedback.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import { Hint } from "@/ui/tooltip.tsx";
import { TextMorph } from "@/ui/motion/text-morph.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import { equalConfigValues } from "../../../harness/workspace/config/values.ts";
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

export function SettingsDisclosure({ title, children }: { title: string; children: ReactNode }) {
	return <Disclosure className="settings-disclosure" summary={title}>
		<div className="settings-disclosure-body">{children}</div>
	</Disclosure>;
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

export function SettingsChoice<T extends string>({ label, value, options, change, disabled }: {
	label: string; value: string; options: readonly (T | { value: T; label: string })[]; change: (value: T) => void; disabled: boolean;
}) {
	return <RadioGroup className="settings-radio-group" orientation="horizontal" aria-label={label} value={value} onValueChange={(value) => change(value as T)} disabled={disabled}>
		{options.map((option) => {
			const { value, label } = typeof option === "string" ? { value: option, label: option } : option;
			return <Label key={value} className="settings-radio-option"><RadioGroupItem value={value} />{label}</Label>;
		})}
	</RadioGroup>;
}

export function SettingsRow({ label, labelStatus, htmlFor, children, reset, disabled, description, layout = "inline" }: {
	label: string; labelStatus?: ReactNode; htmlFor?: string; children: ReactNode; disabled?: boolean; description?: ReactNode;
	layout?: "inline" | "fluid" | "wide" | "choice";
	reset?: { value: unknown; defaultValue: unknown; apply: () => void };
}) {
	return <div className="preference-row" data-layout={layout}>
		<div className="preference-label">
			<label htmlFor={htmlFor}>{label}</label>{labelStatus}
			{reset && !equalConfigValues(reset.value, reset.defaultValue)
				&& <IconButton size="icon-sm" label={`重置${label}`} tooltip="恢复默认" disabled={disabled} onClick={reset.apply}><RotateCcw /></IconButton>}
		</div>
		<div className="preference-control">{children}</div>
		<AnimatePresence initial={false}>
			{description && <Reveal className="preference-description settings-description" style={{ marginTop: "calc(-1 * var(--space-2))" }}>
				<div className="pt-[var(--space-2)]">{description}</div>
			</Reveal>}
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
			<Button disabled={disabled || saving || blocked || count === 0} aria-busy={saving} onClick={save}>保存</Button>
			<Button variant="outline" disabled={saving || count === 0} onClick={discard}>放弃</Button>
		</div>
	</footer>;
}
