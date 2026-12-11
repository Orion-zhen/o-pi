import { defaultModelsPath, ensure_private_config_permissions, loadModelsConfig } from "./config.ts";
import type { ModelsConfig } from "./schema.ts";

/** 请求、模型切换和候选查询使用同一次显式重载的配置。无效配置保留诊断，不阻止打开历史。 */
export class SessionModelConfig {
	private current: ModelsConfig | undefined;
	constructor(private publish: (config: ModelsConfig | undefined, error?: string) => void) {}

	get providers() { return this.current?.providers ?? {}; }

	provider(id: string) { return this.current?.providers[id]; }

	async reload() {
		const path = defaultModelsPath();
		let error: string | undefined;
		try {
			const warning = await ensure_private_config_permissions(path);
			if (warning) console.warn(warning);
			this.current = await loadModelsConfig(path);
		} catch (cause) {
			this.current = undefined;
			error = cause instanceof Error ? cause.message : String(cause);
		}
		this.publish(this.current, error);
	}
}
