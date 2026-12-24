import { useId, useState, type PointerEvent, type ReactNode } from "react";
import { RadioGroup } from "radix-ui";
import { AnimatePresence } from "motion/react";
import { Disclosure } from "@/ui/layout/disclosure.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import { AnimatedBackground } from "@/ui/motion/animated-background.tsx";
import { Bar, changingText, number } from "./shared.tsx";

export function Stack({ parts }: { parts: { label: string; value: number; color: string }[] }) {
	const [hovered, setHovered] = useState<string>();
	const highlight = (label: string, value: number) => ({
		"data-highlight": hovered === undefined ? undefined : hovered === label,
		onPointerEnter: (event: PointerEvent) => { if (value > 0 && event.pointerType !== "touch") setHovered(label); },
		onPointerLeave: () => setHovered(undefined),
	});
	return <div className="report-composition">
		<AnimatePresence initial={false}>{parts.some(part => part.value > 0) && <Reveal className="flow-root">
			<div className="report-stack" aria-hidden="true">
				{parts.map(({ label, value, color }) => <span key={label} {...highlight(label, value)} style={{ backgroundColor: color, flexGrow: value }} />)}
			</div>
		</Reveal>}</AnimatePresence>
		<dl className="report-legend">{parts.map(({ label, value, color }) => <div key={label} {...highlight(label, value)}>
			<dt><span style={{ backgroundColor: color }} />{label}</dt><dd>{changingText(number(value))}</dd>
		</div>)}</dl>
	</div>;
}

interface RankRow {
	label: string;
	value: number | undefined;
	text: string;
	secondary?: number | undefined;
	details: ReactNode;
}

export function Ranking({ rows, danger = false, inline = false }: { rows: RankRow[]; danger?: boolean; inline?: boolean }) {
	const sorted = rows.toSorted((a, b) => (b.value ?? -1) - (a.value ?? -1)
		|| (b.secondary ?? 0) - (a.secondary ?? 0) || a.label.localeCompare(b.label));
	const max = sorted[0]?.value ?? 0;
	return <div className="report-ranking" data-inline={inline}><AnimatePresence initial={false}>{sorted.map(({ label, value, text, details }) =>
		<Reveal layout="position" key={label}>
			<Disclosure className="report-rank" summary={<Bar label={label} text={text} tone={danger && value ? "danger" : "accent"}
				value={inline && value !== undefined && max > 0 ? value / max * 100 : undefined} />}>
				<div className="report-section-body">{details}</div>
			</Disclosure>
		</Reveal>
	)}</AnimatePresence></div>;
}

export function MetricPicker<T extends string>({ label, options, value, onChange }: {
	label: string; options: [T, string][]; value: T; onChange: (value: T) => void;
}) {
	const highlightId = useId();
	return <RadioGroup.Root orientation="horizontal" aria-label={label} className="report-picker" value={value} onValueChange={next => onChange(next as T)}>
		{options.map(([id, name]) => <RadioGroup.Item key={id} value={id} className="animated-background-target">
			<AnimatedBackground active={id === value} layoutId={highlightId} />{name}
		</RadioGroup.Item>)}
	</RadioGroup.Root>;
}
