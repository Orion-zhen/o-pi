import type { AgentState } from "@earendil-works/pi-agent-core";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { installationRoot, packaging } from "../../../harness/platform/installation.ts";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import type { SessionExport } from "../../shared/session-export.ts";
import { readGuiConfig } from "../config/preferences.ts";

export async function sessionExport(manager: SessionManager, state: Pick<AgentState, "systemPrompt" | "tools">): Promise<SessionExport> {
	const file = manager.getSessionFile();
	const header = manager.getHeader();
	if (!file || !header || !existsSync(file)) throw new Error("请先开始一段对话。");
	const config = await readGuiConfig();
	const { theme, theme_color, materials, fonts, font_sizes } = config.state === "ready" ? config.value : config.defaults;
	return {
		name: manager.getSessionName() ?? "未命名会话",
		header, entries: manager.getEntries(), leafId: manager.getLeafId(),
		systemPrompt: state.systemPrompt,
		tools: state.tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
		appearance: { theme, theme_color, materials, fonts, font_sizes },
	};
}

export async function exportHtml(manager: SessionManager, state: Pick<AgentState, "systemPrompt" | "tools">) {
	const data = await sessionExport(manager, state);
	const reader = await readFile(join(installationRoot(), packaging === "source" ? "dist" : "assets", "reader.gz"), "base64");
	return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>opi</title><body><div id="root"></div>
<script id="session-data" type="application/json">${Buffer.from(JSON.stringify(data)).toString("base64")}</script>
<script type="module">
const compressed = await fetch("data:application/gzip;base64,${reader}");
const stream = compressed.body.pipeThrough(new DecompressionStream("gzip"));
const script = document.createElement("script");
script.textContent = await new Response(stream).text();
document.body.append(script);
</script></body></html>`;
}
