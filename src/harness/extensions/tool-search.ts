import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { searchTool } from "../tool-loadout/search-tool.ts";

export default function toolSearch(pi: ExtensionAPI): void {
	let session: ExtensionContext["sessionManager"] | undefined;
	pi.on("session_start", (_event, ctx) => { session = ctx.sessionManager; });
	pi.registerTool(searchTool(pi, () => session));
}
