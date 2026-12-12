import type { AgentState } from "@earendil-works/pi-agent-core";
import type { Nodes } from "mdast";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { join } from "node:path";
import { installationRoot, packaging } from "../../../harness/platform/installation.ts";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import { markdownPlugins } from "../../shared/markdown.ts";
import { sessionMarkdown } from "../../shared/projection/markdown.ts";
import type { SessionExport } from "../../shared/session-export.ts";
import { clean } from "../../../harness/runtime/presentation/text.ts";
import { readGuiConfig } from "../../../harness/runtime/host/config/preferences.ts";

const compress = promisify(gzip);
const markdown = unified().use(remarkParse).use(markdownPlugins);

function readerScripts(entries: SessionExport["entries"]) {
	const scripts = new Set<"math" | "mermaid">();
	function visit(node: Nodes) {
		if (node.type === "code" && node.lang?.toLowerCase() === "mermaid") scripts.add("mermaid");
		if (node.type === "inlineCode" && node.data?.hProperties?.dataMathSource) scripts.add("math");
		if ("children" in node) node.children.forEach(visit);
	}
	for (const text of sessionMarkdown(entries)) {
		const source = clean(text);
		if (/[$\\]|`{3}|~{3}/.test(source)) visit(markdown.parse(source));
		if (scripts.size === 2) break;
	}
	return [...scripts, "reader"];
}

export async function exportHtml(manager: SessionManager, state: Pick<AgentState, "systemPrompt" | "tools">) {
	const header = manager.getHeader();
	if (!existsSync(manager.getSessionFile())) throw new Error("请先开始一段对话。");
	const config = await readGuiConfig();
	const { theme, theme_color, materials, fonts, font_sizes } = config.state === "ready" ? config.value : config.defaults;
	const data: SessionExport = {
		name: manager.getSessionName() ?? "未命名会话",
		header, entries: manager.getEntries(), leafId: manager.getLeafId(),
		systemPrompt: state.systemPrompt,
		tools: state.tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
		appearance: { theme, theme_color, materials, fonts, font_sizes },
	};
	const scripts = readerScripts(data.entries);
	const directory = join(installationRoot(), packaging === "source" ? "dist" : "assets", "reader");
	const [session, ...reader] = await Promise.all([
		compress(JSON.stringify(data)).then(buffer => buffer.toString("base64")),
		...scripts.map(name => readFile(join(directory, `${name}.gz`), "base64")),
	]);
	return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>opi</title><body><div id="root"></div>
<script id="session-data" type="application/gzip">${session}</script>
<script type="module">
async function unpack(data) {
	const compressed = await fetch("data:application/gzip;base64," + data);
	return new Response(compressed.body.pipeThrough(new DecompressionStream("gzip"))).text();
}
globalThis.opiSession = JSON.parse(await unpack(document.getElementById("session-data").textContent));
const script = document.createElement("script");
script.textContent = (await Promise.all(${JSON.stringify(reader)}.map(unpack))).join(";\\n");
document.body.append(script);
</script></body></html>`;
}
