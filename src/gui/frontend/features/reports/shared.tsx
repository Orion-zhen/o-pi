import { useMemo, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { Disclosure } from "@/ui/layout/disclosure.tsx";
import { Crossfade, InlineFade, Reveal } from "@/ui/motion/animated.tsx";
import { settle } from "@/ui/motion/transitions.ts";

const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumFractionDigits: 4 });
export const number = (value: number | undefined) => value === undefined ? "暂无数据" : decimal.format(value);
export const percent = (value: number | undefined) => value === undefined ? "暂无数据" : `${number(value)}%`;
export const money = (value: number | undefined) => value === undefined ? "暂无数据" : usd.format(value);
export const duration = (ms: number | undefined) => ms === undefined ? "暂无数据" : ms < 1000 ? `${number(ms)} ms` : `${number(ms / 1000)} s`;
type Tone = "accent" | "success" | "warning" | "danger";

export function useReportTime(timeZone?: string) {
	return useMemo(() => {
		const formatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone });
		return { timeZone, format: (value: string) => formatter.format(new Date(value)) };
	}, [timeZone]);
}
export type ReportTime = ReturnType<typeof useReportTime>;

export function changingText(value: ReactNode) {
	return typeof value === "string" ? <Crossfade value={value} /> : value;
}

export function Metrics({ items }: { items: { label: string; value: ReactNode; tone?: Tone }[] }) {
	return <dl className="report-metrics">{items.map((item) => <div className="report-metric" key={item.label} data-tone={item.tone}>
		<dt>{item.label}</dt><dd>{changingText(item.value)}</dd>
	</div>)}</dl>;
}

export function Group({ title, caption, children }: { title?: string; caption?: string; children: ReactNode }) {
	return <section className="report-group" aria-label={title}>
		{title && <h3>{title}{caption && <small>{changingText(caption)}</small>}</h3>}
		<div className="report-group-body">{children}</div>
	</section>;
}

export function Section({ title, summary, children }: { title: string; summary?: ReactNode; children: ReactNode }) {
	return <Disclosure className="report-section" aria-label={title} summary={<span className="report-summary">
		<span>{title}</span>{summary != null && <small>{changingText(summary)}</small>}
	</span>}><div className="report-section-body">{children}</div></Disclosure>;
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
	return <dl className="report-facts">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function Bar({ label, value, text, hint, tone = "accent" }: { label: string; value: number | undefined; text?: string; hint?: string; tone?: Tone }) {
	const display = text ?? percent(value);
	return <span className="report-bar" data-tone={tone}>
		<span className="report-bar-label"><span>{label}</span><strong>{changingText(display)}</strong></span>
		<AnimatePresence initial={false}>{value !== undefined && <InlineFade className="report-meter" transition={settle}
			initial={{ height: 0, scaleX: 0, opacity: 0 }} animate={{ height: "auto", scaleX: 1, opacity: 1 }} exit={{ height: 0, scaleX: 0, opacity: 0 }}>
			<meter min={0} max={100} value={Math.min(100, Math.max(0, value))} aria-label={label} aria-valuetext={display} />
		</InlineFade>}</AnimatePresence>
		{hint && <small>{changingText(hint)}</small>}
	</span>;
}

export function ReportData({ empty, children }: { empty: string | false; children: ReactNode }) {
	return <div className="report-data"><AnimatePresence initial={false}>
		<Reveal className="report-data-body" key={empty ? "empty" : "data"}>{empty ? <Empty>{empty}</Empty> : children}</Reveal>
	</AnimatePresence></div>;
}

export function Empty({ children }: { children: ReactNode }) {
	return <p className="report-empty">{children}</p>;
}

export function ReportStamp({ at, time }: { at: string; time: ReportTime }) {
	return <p className="report-stamp">快照时间 <time dateTime={at}>{changingText(time.format(at))}</time>{time.timeZone && ` · ${time.timeZone}`}</p>;
}
