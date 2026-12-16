import { resolve } from "node:path";
import { ENV_AGENT_DIR, normalizePath } from "../platform/storage/agent-paths.ts";

export async function initializeApplication(agentDir?: string) {
	if (agentDir) process.env[ENV_AGENT_DIR] = resolve(normalizePath(agentDir));
	await import("./environment.ts");
	// Bun 原生读取代理环境变量，Desktop 由 Electron 接管 fetch。
	const { HTTP_PROXY, HTTPS_PROXY, http_proxy, https_proxy } = process.env;
	if (!process.versions.bun && !process.versions.electron && (HTTP_PROXY || HTTPS_PROXY || http_proxy || https_proxy)) {
		const { EnvHttpProxyAgent, setGlobalDispatcher } = await import("undici");
		setGlobalDispatcher(new EnvHttpProxyAgent());
	}
}
