import { memo } from "react";
import { Info } from "lucide-react";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/floating/popover.tsx";
import type { replyMetrics } from "../../../../../client/chat/reply-metrics.ts";

export const MessageIdentity = memo(function MessageIdentity({ name, timestamp }: { name: string; timestamp: number }) {
	const date = new Date(timestamp);
	const pad = (value: number) => String(value).padStart(2, "0");
	const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
	const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
	const seconds = pad(date.getSeconds());
	return <header className="message-identity">
		<strong>{name}</strong>
		<time dateTime={date.toISOString()} aria-label={`${day} ${time}:${seconds}`}><span>{day}</span> {time}<span>:{seconds}</span></time>
	</header>;
});

export const ReplyMetrics = memo(function ReplyMetrics({ scope = "本轮", speed, ...metrics }: ReturnType<typeof replyMetrics> & { scope?: "本轮" | "本条"; speed: number | null }) {
	const number = (value: number) => value.toLocaleString("en-US");
	const title = `${scope}消息统计`;
	const items = [
		["输入", number(metrics.input)],
		["输出", number(metrics.output)],
		["缓存读取", number(metrics.cacheRead)],
		["缓存写入", number(metrics.cacheWrite)],
		[metrics.costFromProvider ? "费用" : "估算费用", `$${metrics.cost.toFixed(4)}`],
		["速度", speed === null ? "—" : `${speed.toFixed(1)} tok/s`],
	] as const;
	return <>
		<footer className="reply-metrics" aria-label={title}>
			{items.map(([label, value]) => <span key={label}>{label} {value}</span>)}
		</footer>
		<Popover>
			<PopoverTrigger asChild>
				<IconButton className="reply-metrics-trigger" label={`查看${title}`} size="icon-xs"><Info /></IconButton>
			</PopoverTrigger>
			<PopoverContent className="usage-details" side="top" align="end" hideWhenDetached aria-label={title}>
				<strong>{title}</strong>
				<dl>{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
			</PopoverContent>
		</Popover>
	</>;
});
