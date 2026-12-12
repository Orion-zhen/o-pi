import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { canUseResetCredit, expiryDistance, usageErrorText, usageMeter } from "../../harness/runtime/presentation/usage.ts";
import type { UsageSnapshot, UsageWindow } from "../../harness/models/usage/types.ts";
import { bold, line, type Theme } from "../ui/theme.ts";

const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

function pair(width: number, left: string, right: string) {
	const space = width - visibleWidth(left) - visibleWidth(right);
	return left + (space >= 2 ? " ".repeat(space) : "\n") + right;
}

// 按整组数据确定列宽，窄屏下每条记录改为纵向排列，保留金额精度和完整时间。
function table<T>(width: number, theme: Theme, items: T[], fields: [string, (item: T) => string][]) {
	const columns = fields.map(([title, format]) => ({ title: theme.muted(title), format, size: visibleWidth(title) }));
	const rows = items.map(item => columns.map(column => {
		const value = column.format(item);
		column.size = Math.max(column.size, visibleWidth(value));
		return { column, value };
	}));
	const spare = width - columns.reduce((sum, column) => sum + column.size, 0);
	const gap = Math.floor(spare / (columns.length - 1));
	if (gap < 4) {
		return rows.map(row => row.map(({ column, value }) => pair(width, column.title, value)).join("\n")).join("\n\n");
	}
	const header = columns.map(column => ({ column, value: column.title }));
	return [header, ...rows].map(row => row.map(({ column, value }) =>
		value + " ".repeat(column.size - visibleWidth(value))).join(" ".repeat(gap)).trimEnd()).join("\n");
}

function windowText(window: UsageWindow, theme: Theme, width: number, date: (iso: string) => string) {
	const { muted, rule, teal } = theme;
	const label = (window.sectionLabel ? teal(line(window.sectionLabel)) + muted(" · ") : "") + bold(line(window.label));
	const { remaining, tone } = usageMeter(window.usedPercent);
	const color = tone === "success" ? theme.good : theme[tone];
	const amount = remaining === undefined ? muted("用量暂不可用") : color(bold(`剩余 ${decimal.format(remaining)}%`));
	const reset = window.resetsAt ? date(window.resetsAt) : "未提供";
	const resetTitle = muted("重置时间");
	const bar = (size: number) => {
		if (remaining === undefined) return " ".repeat(size);
		const filled = Math.round(size * remaining / 100);
		return color("━".repeat(filled)) + rule("─".repeat(size - filled));
	};

	// 左侧把比例贴近进度条，右侧单列重置时间。窄屏优先保留完整的窗口名。
	const gutter = "      ";
	const meterWidth = width - gutter.length - visibleWidth("0000/00/00 00:00");
	if (meterWidth >= visibleWidth(label) + visibleWidth(amount) + 4) {
		return pair(meterWidth, label, amount) + gutter + resetTitle + "\n" + bar(meterWidth) + gutter + reset;
	}
	const rows = [pair(width, label, amount)];
	if (remaining !== undefined) rows.push(bar(width));
	rows.push(pair(width, resetTitle, reset));
	return rows.join("\n");
}

export function usageText(value: UsageSnapshot | "aborted") {
	if (value === "aborted") return "用量情况查询已取消。";
	const { generatedAt, timeZone, providers } = value;
	const clock = new Intl.DateTimeFormat("zh-CN", {
		timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
	});
	const date = (iso: string) => clock.format(new Date(iso));
	const dateStamp = date(generatedAt);
	return (theme: Theme, inner: number) => {
		const { accent, muted, rule, teal, warning, danger } = theme;
		const margin = inner >= 68 ? "  " : "";
		const indent = inner >= 40 ? "  " : "";
		const width = inner - 2 * margin.length - indent.length;
		const sections: string[] = [];
		if (!providers.length) sections.push(muted("暂无已配置的套餐或 API 余额服务。"));
		for (const provider of providers) {
			const subtitle = provider.kind === "plan" ? provider.plan : provider.kind === "balance" ? "API 余额" : undefined;
			const title = accent(bold(line(provider.name))) + (subtitle ? muted("  ·  " + line(subtitle)) : "");
			const ruleWidth = width + indent.length - visibleWidth(title) - 3;
			const heading = title + (ruleWidth > 0 ? "   " + rule("─".repeat(ruleWidth)) : "");
			const rows: string[] = [];
			if (provider.kind === "error") {
				rows.push(danger(usageErrorText(provider.error)));
			} else if (provider.kind === "balance") {
				rows.push(provider.balances.length ? table(width, theme, provider.balances, [
					["可用余额", b => teal(bold(`${b.currency} ${b.total}`))],
					["充值余额", b => `${b.currency} ${b.toppedUp}`],
					["赠金余额", b => `${b.currency} ${b.granted}`],
				]) : muted("服务商未提供余额明细。"));
				if (!provider.isAvailable) rows.push(warning("余额不足，暂不可调用 API"));
			} else {
				if (!provider.windows.length) rows.push(muted("服务商暂未提供额度窗口。"));
				for (const window of provider.windows) rows.push(windowText(window, theme, width, date));
				for (const detail of provider.details) rows.push(muted(line(detail.label)) + "   " + line(detail.value));
			}
			if (provider.kind === "plan" && provider.resetCredits) {
				const { availableCount, credits } = provider.resetCredits;
				rows.push(bold("重置额度") + "   " + teal(`${decimal.format(availableCount)} 次可用`));
				if (!credits) rows.push(muted("服务商未提供重置额度明细。"));
				else if (!credits.length) rows.push(muted("暂无重置额度记录。"));
				else rows.push(table(width, theme, credits, [
					["状态", c => c.status !== "available" ? muted(line(c.status))
						: canUseResetCredit(c, availableCount, generatedAt) ? theme.good("可用") : muted("不可用")],
					["发放时间", c => date(c.grantedAt)],
					["到期时间", c => c.expiresAt ? date(c.expiresAt) : muted("无到期时间")],
					["距到期", c => c.expiresAt ? expiryDistance(c.expiresAt, generatedAt) : muted("—")],
				]));
			}
			const body = wrapTextWithAnsi(rows.join("\n\n"), width).map(row => margin + indent + row);
			sections.push([margin + heading, "", ...body].join("\n"));
		}
		sections.push(margin + muted(`快照时间 ${dateStamp} · ${line(timeZone)}`));
		return sections.join("\n\n");
	};
}
