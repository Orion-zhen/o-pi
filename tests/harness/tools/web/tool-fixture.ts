import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import type { Server } from "node:net";
import { beforeEach, onTestFinished } from "vitest";

import { preflightWebFetch } from "../../../../src/harness/tools/web/fetch/approval-preflight.ts";
import { createWebTools } from "../../../../src/harness/tools/web/register.ts";
import { useTestConfigs } from "../../../helpers/lifecycle.ts";
import { captureTools, type CapturedTool } from "../../../helpers/tools.ts";

export async function listen(server: Server) {
	onTestFinished(() => server[Symbol.asyncDispose]());
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("缺少 TCP 端口");
	return address.port;
}

export async function approved(url: string, extra: Record<string, unknown> = {}) {
	const params = { url, ...extra };
	const result = await preflightWebFetch(params);
	if ("error" in result) throw new Error(result.error);
	if (!result.grantPrivateAccess) throw new Error("预检未识别私网地址");
	result.grantPrivateAccess();
	return params;
}

export function useWebTools() {
	const configFile = useTestConfigs();
	let tools: CapturedTool[];
	beforeEach(() => {
		const { registered, register } = captureTools();
		tools = registered;
		return createWebTools(register);
	});
	function configure(config: unknown) {
		return writeFile(configFile("web-tools"), JSON.stringify(config));
	}
	function execute(name: "websearch" | "webfetch", params: Record<string, unknown>, vision = false) {
		const tool = tools.find(tool => tool.name === name);
		if (!tool) throw new Error(`缺少工具 ${name}`);
		return tool.execute(name, params, undefined, undefined, { model: { input: vision ? ["text", "image"] : ["text"] } });
	}
	return { configure, execute };
}
