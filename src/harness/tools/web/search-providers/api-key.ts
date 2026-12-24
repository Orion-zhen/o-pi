import { executeWithDefaultShell, resolveConfigValueUncached } from "../../../config/resolve-value.ts";

const commandResultCache = new Map<string, string>();

/** 缺少凭据时跳过提供方或匿名访问，不阻止路由回退。 */
export function resolveSearchApiKey(config: string): string | undefined {
	if (config.startsWith("!")) {
		const cached = commandResultCache.get(config);
		if (cached !== undefined) return cached;
		const key = executeWithDefaultShell(config.slice(1));
		if (key !== undefined) commandResultCache.set(config, key);
		return key;
	}
	const resolved = resolveConfigValueUncached(config);
	return resolved?.trim() ? resolved : undefined;
}
