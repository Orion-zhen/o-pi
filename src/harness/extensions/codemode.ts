import { codemodeRenderers } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/codemode/renderer.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ScriptDirectory, scriptTool } from "../tool-loadout/codemode.ts";

export default function codemode(pi: ExtensionAPI): void {
	const directory = new ScriptDirectory();
	pi.registerTool({ ...codemodeRenderers, ...scriptTool(directory, () => pi.getAllTools(), (type, data) => pi.appendEntry(type, data)) });
	pi.on("tool_call", event => {
		if (event.parentToolCallId === undefined && pi.getActiveTools().includes("codemode")) return directory.blockDirect(event.toolName);
	});
	pi.on("before_agent_start", ({ systemPromptOptions: options }) => {
		const active = pi.getActiveTools();
		const section = directory.section(pi.getAllTools(), new Set(active), pi.getSettings().codemode?.inlineBudget, true);
		if (section) options.sections.codemode = section;
		else delete options.sections.codemode;
		if (active.includes("codemode") && directory.hasUnlistedDirect) {
			pi.setActiveTools(active);
			options.hiddenTools = [...new Set([...options.hiddenTools, ...directory.hiddenNames])];
		}
	});
}
