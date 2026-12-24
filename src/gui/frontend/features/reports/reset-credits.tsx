import { Check, Flame, LoaderCircle } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { UsageResetCredits } from "../../../../harness/models/usage/types.ts";
import { canUseResetCredit, expiryDistance } from "../../../../client/usage.ts";
import { Button } from "@/ui/controls/button.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { useConfirmation } from "@/ui/feedback/use-confirmation.ts";
import { Empty, number, type ReportTime } from "./shared.tsx";

export interface ResetCreditAction {
	use(creditId: string): void;
	disabled: boolean;
	pendingId: string | undefined;
}

export function ResetCredits({ value, time, generatedAt, action }: {
	value: UsageResetCredits;
	time: ReportTime;
	generatedAt: string;
	action: ResetCreditAction;
}) {
	const confirmation = useConfirmation();
	return <section className="reset-credits" aria-label="重置额度">
		<header><h4>重置额度</h4><span>{number(value.availableCount)} 次可用</span></header>
		{value.credits === undefined ? <Empty>服务商未提供重置额度明细。</Empty>
			: value.credits.length === 0 ? <Empty>暂无重置额度记录。</Empty>
				: <ol>{value.credits.map((credit, index) => {
					const id = credit.id;
					const confirming = id !== undefined && confirmation.armed === id;
					const pending = id !== undefined && action.pendingId === id;
					return <li key={id ?? index}>
						{credit.status !== "available" && <span className="reset-credit-status">{credit.status}</span>}
						<dl><dt>发放时间</dt><dd><time dateTime={credit.grantedAt}>{time.format(credit.grantedAt)}</time></dd></dl>
						<dl><dt>到期时间</dt><dd>{credit.expiresAt === undefined ? "无到期时间" : <time dateTime={credit.expiresAt}>{time.format(credit.expiresAt)}</time>}</dd></dl>
						<dl className="reset-credit-remaining"><dt>距到期</dt><dd>{expiryDistance(credit.expiresAt, generatedAt)}</dd></dl>
						{id !== undefined && <Hint content={confirming ? "确定消耗这张重置卡" : "使用这张重置卡"} disabled={action.disabled}><Button
							{...confirmation.props(id, () => action.use(id))}
							variant="outline" size="sm" className="reset-credit-use"
							data-confirming={confirming || pending}
							disabled={action.disabled || !canUseResetCredit(credit, value.availableCount, generatedAt)}
							aria-busy={pending}
						>
							<MorphIcon icon={pending ? LoaderCircle : confirming ? Check : Flame} spring="smooth" size="1em"
								className={pending ? "animate-spin" : undefined} />
							{pending ? "使用中" : confirming ? "确定" : "使用"}
						</Button></Hint>}
					</li>;
				})}</ol>}
	</section>;
}
