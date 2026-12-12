import type { AuthResult } from "@earendil-works/pi-ai";
import { usageCommand as createCommand } from "../../../src/harness/bindings/usage.ts";
import { UsageService } from "../../../src/harness/usage/service.ts";
import { renderUsage, renderUsageNotification } from "../../../src/harness/usage/presentation/render.ts";
import { openScrollViewer } from "../../../src/tui/components/scroll-viewer.ts";
import type { DialogUI } from "../../../src/tui/render.ts";
import type { UsageContext } from "../../../src/harness/usage/auth.ts";

const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "account-123" } };
export const codexAuth = { source: "OAuth", auth: { apiKey: `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature` } };

export function usageCommand() {
	return createCommand<UsageContext & { ui: Pick<DialogUI, "notify">; mode: string }>(new UsageService(), ({ ui, mode }, result) => {
		if (mode === "tui") return openScrollViewer(ui as DialogUI, { bodyRowsRatio: 0.72, fillBody: false, overlayOptions: {} }, width => renderUsage(result, width));
		ui.notify(renderUsageNotification(result), result === "aborted" ? "error" : "info");
	}).handler;
}

export function usageContext(credentials: Record<string, AuthResult>, signal?: AbortSignal): UsageContext {
	return { signal, modelRegistry: { getProviderAuth: async id => credentials[id] } };
}
