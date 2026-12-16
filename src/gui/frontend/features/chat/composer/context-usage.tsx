import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover.tsx";
import type { SessionSnapshot } from "../../../../../protocol/session-snapshot.ts";
import { contextMessages } from "../../../../../client/chat/locate.ts";
import { summarizeUsage } from "../../../../../harness/observability/stats/usage.ts";
import { IconButton } from "@/ui/icon-button.tsx";
import { ContextRing } from "@/ui/context-ring.tsx";

export function ContextUsage({ snapshot }: { snapshot: SessionSnapshot }) {
	const { totalObservedTokens, costUsd, costFromProvider } = snapshot.stats;
	const tokens = snapshot.context?.tokens;
	const capacity = snapshot.model?.contextWindow;
	const percent = snapshot.context?.percent;
	const usage = percent == null ? "待估算" : `${percent.toFixed(1)}%`;
	return (
		<Popover>
			<PopoverTrigger asChild>
				<IconButton label={`上下文占用 ${usage}`} className="context-usage">
					<ContextRing className="size-5" percent={percent} />
				</IconButton>
			</PopoverTrigger>
				<PopoverContent className="context-details" side="top" align="end" sideOffset={6} collisionPadding={8} aria-label="上下文详情">
					<strong>上下文占用 {usage}</strong>
					<dl>
						<div><dt>已用 tokens</dt><dd>{tokens == null ? "待估算" : tokens.toLocaleString()}</dd></div>
						<div><dt>上下文容量</dt><dd>{capacity == null ? "未选择模型" : capacity.toLocaleString()}</dd></div>
						<div><dt>已启用工具</dt><dd>{snapshot.tools.filter((tool) => tool.enabled).length}</dd></div>
						<div><dt>累计 tokens</dt><dd>{totalObservedTokens.toLocaleString()}</dd></div>
						{costUsd !== undefined && <div><dt>{costFromProvider ? "费用" : "估算费用"}</dt><dd>${costUsd.toFixed(4)}</dd></div>}
					</dl>
					<ContextCache snapshot={snapshot} />
				</PopoverContent>
		</Popover>
	);
}

function ContextCache({ snapshot }: { snapshot: SessionSnapshot }) {
	const { usage, cache } = summarizeUsage(contextMessages(snapshot).filter((message) => message.role === "assistant"));
	const hitRate = (value: number | undefined) => value === undefined ? "暂无数据" : `${value.toFixed(1)}%`;
	return <>
		<strong>对话缓存命中</strong>
		<dl>
			<div><dt>最近命中率</dt><dd>{hitRate(cache.latestHitRate)}</dd></div>
			<div><dt>累计命中率</dt><dd>{hitRate(cache.totalHitRate)}</dd></div>
			<div><dt>缓存读取 tokens</dt><dd>{usage.cacheReadTokens.toLocaleString()}</dd></div>
			<div><dt>缓存写入 tokens</dt><dd>{usage.cacheWriteTokens.toLocaleString()}</dd></div>
		</dl>
	</>;
}
