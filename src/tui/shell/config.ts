import { CONFIG_DEFINITIONS, loadMergedConfig } from "../../harness/config/loader.ts";
import type { TuiConfig } from "./types.ts";

/** 配置加载器负责校验、合并和复制，这里只剔除文件元数据。 */
export async function loadTuiConfig(): Promise<TuiConfig> {
	const { $schema: _schema, ...config } = await loadMergedConfig<TuiConfig & { $schema?: string }>(CONFIG_DEFINITIONS.tui);
	return config;
}
