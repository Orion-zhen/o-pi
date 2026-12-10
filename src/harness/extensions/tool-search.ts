import { createToolSearchExtension, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { needsToolSearch } from "../tool-loadout/search.ts";

/** 保留原生搜索与加载行为，只投影当前请求需要的声明。 */
export default function toolSearch(pi: ExtensionAPI): void {
	let session: ExtensionContext["sessionManager"] | undefined;
	pi.on("session_start", (_event, ctx) => { session = ctx.sessionManager; });
	createToolSearchExtension()({
		...pi,
		registerTool(tool) {
			pi.registerTool({
				...tool,
				defaultActive: true,
				prepareLoadout({ registered, declared, getExposure }) {
					const active = new Set(declared.map(({ name }) => name));
					const tools = registered.map(({ name, parameters }) => ({ name, parameters, exposure: getExposure(name) }));
					return needsToolSearch(tools, active, session) ? undefined : { hiddenDeclarations: [tool.name] };
				},
			});
		},
	});
}
