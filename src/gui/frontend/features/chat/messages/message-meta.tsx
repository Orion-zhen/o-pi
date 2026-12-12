import { memo } from "react";
import type { replyMetrics } from "../../../../../harness/runtime/presentation/transcript/metrics.ts";

export const MessageIdentity = memo(function MessageIdentity({ name, timestamp }: { name: string; timestamp: number }) {
	const date = new Date(timestamp);
	const pad = (value: number) => String(value).padStart(2, "0");
	const time = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
	return <header className="message-identity"><strong>{name}</strong><time dateTime={date.toISOString()}>{time}</time></header>;
});

export const ReplyMetrics = memo(function ReplyMetrics({ scope = "本轮", speed, ...metrics }: ReturnType<typeof replyMetrics> & { scope?: "本轮" | "本条"; speed: number | null }) {
	const number = (value: number) => value.toLocaleString("en-US");
	return <footer className="reply-metrics" aria-label={`${scope}消息统计`}>
		<span>输入 {number(metrics.input)}</span>
		<span>输出 {number(metrics.output)}</span>
		<span>缓存读取 {number(metrics.cacheRead)}</span>
		<span>缓存写入 {number(metrics.cacheWrite)}</span>
		<span>{metrics.costFromProvider ? "费用" : "估算费用"} ${metrics.cost.toFixed(4)}</span>
		<span>速度 {speed === null ? "—" : `${speed.toFixed(1)} tok/s`}</span>
	</footer>;
});
