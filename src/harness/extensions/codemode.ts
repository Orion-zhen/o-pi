import { createCodemodeExtension, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isIndirectExposure } from "../tool-loadout/search.ts";

/** 原生 only 模式负责直接工具，已加载的延迟工具也只允许从脚本调用。 */
export default function codemode(pi: ExtensionAPI): void {
	let hidden = new Set<string>();
	let hasUnlistedDirect = false;
	pi.on("tool_call", (event) => {
		if (event.parentToolCallId !== undefined || !pi.getActiveTools().includes("codemode")) return;
		if (event.toolName === "tool_search") return { block: true, reason: "Use api() inside a codemode script." };
		if (hidden.has(event.toolName)) return { block: true, reason: "Codemode is active. Call this tool from a codemode script." };
	});
	createCodemodeExtension({ mode: "only" })({
		...pi,
		registerTool(tool) {
			pi.registerTool({
				...tool,
				prepareLoadout(loadout) {
					const native = tool.prepareLoadout?.(loadout);
					hidden = new Set(native?.hiddenDeclarations);
					hasUnlistedDirect = false;
					for (const { name } of loadout.declared) {
						const exposure = loadout.getExposure(name);
						if (isIndirectExposure(exposure)) hidden.add(name);
						if (exposure === "direct" && !hidden.has(name)) hasUnlistedDirect = true;
					}
					return { ...native, hiddenDeclarations: [...hidden] };
				},
			});
		},
	});
	pi.on("before_agent_start", ({ systemPromptOptions }) => {
		if (!hasUnlistedDirect) return;
		const active = pi.getActiveTools();
		if (!active.includes("codemode")) return;
		// 新目录包含了上一轮迟到的直接工具。同步 SDK 的基础声明，供 GUI 和本轮使用规则读取。
		pi.setActiveTools(active);
		systemPromptOptions.hiddenTools = [...new Set([...systemPromptOptions.hiddenTools, ...hidden])];
	});
}
