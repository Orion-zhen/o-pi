import type { CommandNotifications } from "../runtime/session/tool-context.ts";
import type { ExtensionCommandContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { canPresent, type Presenter } from "../presentation/presenter.ts";
import type { UsageContext } from "../usage/auth.ts";
import { UsageService } from "../usage/service.ts";
import { UsageRequestError, type UsageSnapshot } from "../usage/types.ts";

const COMMAND_DESCRIPTION = "Show plan usage and API balances.";
const COMMAND_USAGE = "Usage: /usage [refresh]";

/** 注册 /usage，查询套餐用量与 API 余额。 */
export default function usageExtension(
	pi: Pick<ExtensionAPI, "registerCommand">,
	present?: Presenter<(ctx: ExtensionCommandContext, result: UsageSnapshot | "aborted") => Promise<void>>,
	service = new UsageService(),
): void {
	pi.registerCommand("usage", usageCommand(service, async (ctx: ExtensionCommandContext, result) => {
		if (present && canPresent(ctx, present)) return present.show(ctx, result);
		const { renderUsageNotification } = await import("../usage/presentation/render.ts");
		ctx.ui.notify(renderUsageNotification(result), result === "aborted" ? "error" : "info");
	}));
}

export function usageCommand<C extends UsageContext & CommandNotifications>(service: UsageService, show: (ctx: C, result: UsageSnapshot | "aborted") => void | Promise<void>) {
	return {
		name: "usage",
		description: COMMAND_DESCRIPTION,
		getArgumentCompletions: (prefix: string) => [
			{ value: "refresh", label: "refresh", description: "跳过缓存，刷新用量情况" },
		].filter((item) => item.value.startsWith(prefix.trimStart())),
		async handler(args: string, ctx: C) {
			const argument = args.trim();
			if (argument !== "" && argument !== "refresh") {
				ctx.ui.notify(COMMAND_USAGE, "warning");
				return;
			}

			let result: UsageSnapshot | "aborted";
			try {
				result = await service.load(ctx, argument === "refresh");
			} catch (error) {
				if (!(error instanceof UsageRequestError) || error.code !== "aborted") throw error;
				result = "aborted";
			}

			await show(ctx, result);
		},
	};
}
