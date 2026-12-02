import type { Theme } from "@earendil-works/pi-coding-agent";
import { lit, num, obj, opt, str } from "@earendil-works/pi-schema";
import type { Text } from "@earendil-works/pi-tui";
import { fallbackTextResult, textComponent, type ToolResult } from "../text-result.ts";

export const progressCard = obj({ status: lit("progress"), phase: str(), received_bytes: opt(num()) }, { open: true });
export const errorFields = {
	status: lit("failed"), error: obj({ code: str(), message: str() }, { open: true }), http_status: opt(num()), duration_ms: opt(num()),
};

type CardTheme = Pick<Theme, "fg" | "bold">;
interface Context {
	lastComponent: unknown;
	state: { call?: Text };
	args: unknown;
}

/** 收到首个结果（含进度）后只显示结果卡。 */
export function webToolRenderers(
	formatCall: (args: unknown, theme: CardTheme) => string,
	formatResult: (details: unknown, expanded: boolean, theme: CardTheme, args: unknown) => string | undefined,
) {
	return {
		renderCall(args: unknown, theme: CardTheme, context: Context) {
			const text = textComponent(context.lastComponent);
			context.state.call = text;
			text.setText(formatCall(args, theme));
			return text;
		},
		renderResult(result: ToolResult, { expanded }: { expanded: boolean }, theme: CardTheme, context: Context) {
			context.state.call?.setText("");
			const text = textComponent(context.lastComponent);
			text.setText(formatResult(result.details, expanded, theme, context.args) ?? fallbackTextResult(result, expanded, theme));
			return text;
		},
	};
}
