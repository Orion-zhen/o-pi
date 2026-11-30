import type { LoadedMcpConfig, McpServerConfig } from "@earendil-works/pi-coding-agent";

/** 两端只交换发现和展示所需的字段。连接参数留在定义服务的一端。 */
export function mcpPresentation({ enabled, description, exposure, toolExposure, timeout }: McpServerConfig) {
	return { ...(enabled !== undefined && { enabled }), ...(description !== undefined && { description }), ...(exposure && { exposure }), ...(toolExposure && { toolExposure }), ...(timeout !== undefined && { timeout }) };
}
export type McpCatalog = Pick<LoadedMcpConfig, "autoEnableCodemode" | "errors"> & {
	servers: Array<{ name: string; presentation: ReturnType<typeof mcpPresentation> }>;
};
