import { Popover, PopoverContent, PopoverTrigger } from "@/ui/floating/popover.tsx";
import type { SessionFrame } from "@/features/sessions/session-state.ts";
import type { ClientQueryResults } from "../../../../../protocol/queries.ts";
import { contextMessages } from "../../../../../client/chat/locate.ts";
import { summarizeUsage } from "../../../../../harness/observability/stats/usage.ts";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { ContextRing } from "@/ui/icons/context-ring.tsx";

type UsageProps = { snapshot: SessionFrame | ClientQueryResults["subagentTranscript"] };

export function ContextUsage({ snapshot, inMenu }: UsageProps & { inMenu?: boolean }) {
	const main = "stats" in snapshot;
	const percent = snapshot.context?.percent;
	const usage = percent == null ? "待估算" : `${percent.toFixed(1)}%`;
	return (
		<Popover>
			<PopoverTrigger asChild>
				<IconButton label={`上下文占用 ${usage}`} className="context-usage" size={main ? "icon" : "icon-sm"}>
					<ContextRing className="size-(--icon-medium)" percent={percent} />{inMenu && `上下文占用 ${usage}`}
				</IconButton>
			</PopoverTrigger>
			<PopoverContent className="usage-details" side={main ? "top" : "bottom"} align="end" sideOffset={6} collisionPadding={8} aria-label="上下文详情">
				<strong>上下文占用 {usage}</strong>
				<ContextDetails snapshot={snapshot} />
			</PopoverContent>
		</Popover>
	);
}

function ContextDetails({ snapshot }: UsageProps) {
	const main = "stats" in snapshot;
	const tokens = snapshot.context?.tokens;
	const capacity = snapshot.context?.contextWindow;
	const messages = main ? contextMessages(snapshot) : snapshot.messages;
	const { usage, cache } = summarizeUsage(messages.filter(message => message.role === "assistant"));
	const { totalObservedTokens, costUsd, costFromProvider } = main ? snapshot.stats : usage;
	const hitRate = (value: number | undefined) => value === undefined ? "暂无数据" : `${value.toFixed(1)}%`;
	return <>
		<dl>
			<div><dt>已用 tokens</dt><dd>{tokens == null ? "待估算" : tokens.toLocaleString()}</dd></div>
			<div><dt>上下文容量</dt><dd>{capacity?.toLocaleString() ?? (main ? "未选择模型" : "待估算")}</dd></div>
			{main && <div><dt>已启用工具</dt><dd>{snapshot.tools.filter(tool => tool.enabled).length}</dd></div>}
			<div><dt>累计 tokens</dt><dd>{totalObservedTokens.toLocaleString()}</dd></div>
			{costUsd !== undefined && <div><dt>{costFromProvider ? "费用" : "估算费用"}</dt><dd>${costUsd.toFixed(4)}</dd></div>}
		</dl>
		<strong>对话缓存命中</strong>
		<dl>
			<div><dt>最近命中率</dt><dd>{hitRate(cache.latestHitRate)}</dd></div>
			<div><dt>累计命中率</dt><dd>{hitRate(cache.totalHitRate)}</dd></div>
			<div><dt>缓存读取 tokens</dt><dd>{usage.cacheReadTokens.toLocaleString()}</dd></div>
			<div><dt>缓存写入 tokens</dt><dd>{usage.cacheWriteTokens.toLocaleString()}</dd></div>
		</dl>
	</>;
}
