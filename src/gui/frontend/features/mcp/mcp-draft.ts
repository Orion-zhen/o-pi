import { isRecord } from "../../../../harness/platform/record.ts";
import { mcpNameKey, parseMcpConfig, validateMcpConfig, validateMcpServer, type McpConfig, type McpIssue, type McpObject } from "../../../../harness/tools/mcp/editor.ts";

const mcpMapFields = ["env", "headers", "toolExposure"] as const;
export type McpMapField = typeof mcpMapFields[number];
export const mcpAuthModes = ["auto", "bearer", "headers", "provider"] as const;
export type McpAuthMode = typeof mcpAuthModes[number];
type McpArgument = { id: number; value: unknown };
export type McpPair = McpArgument & { key: string };
export type McpServerDraft = EditableMcpServer | { id: number; name: string; raw: unknown };
export interface EditableMcpServer {
	id: number;
	name: string;
	config: McpObject;
	authMode: McpAuthMode;
	args?: McpArgument[];
	maps: Partial<Record<McpMapField, McpPair[]>>;
}
export interface McpDraft { root: McpObject; servers: McpServerDraft[] }

let nextId = 0;
export function mcpId(): number { return nextId++; }

export function setMcpField(config: McpObject, key: string, value: unknown): McpObject {
	const next = { ...config, [key]: value };
	if (value === undefined) delete next[key];
	return next;
}

export const isAuthorization = (row: McpPair) => row.key.toLowerCase() === "authorization";

export function createMcpServer(name: string, value: unknown, previous?: McpServerDraft): McpServerDraft {
	const id = previous?.id ?? mcpId();
	if (!isRecord(value)) return { id, name, raw: value };
	const original = previous && "config" in previous ? previous : undefined;
	const config = { ...value };
	const maps: EditableMcpServer["maps"] = {};
	for (const field of mcpMapFields) if (isRecord(config[field])) {
		const ids = new Map(original?.maps[field]?.map(({ key, id }) => [key, id]));
		maps[field] = Object.entries(config[field]).map(([key, value]) => ({ id: ids.get(key) ?? mcpId(), key, value }));
		delete config[field];
	}
	const args = Array.isArray(config.args)
		? config.args.map((value: unknown, index) => ({ id: original?.args?.[index]?.id ?? mcpId(), value }))
		: undefined;
	if (args) delete config.args;
	const authorization = maps.headers?.find(isAuthorization);
	const bearer = typeof authorization?.value === "string" && authorization.value.startsWith("Bearer ");
	const authMode = config.auth !== undefined ? "provider" : bearer ? "bearer" : maps.headers?.length ? "headers" : "auto";
	return { id, name, config, authMode, maps, ...(args ? { args } : {}) };
}

export function copyMcpServer(server: McpServerDraft, name: string): McpServerDraft {
	return { ...server, name, id: mcpId() };
}

export function createMcpDraft({ mcpServers, ...root }: McpConfig, previous?: McpDraft): McpDraft {
	// 从源码恢复表单时按服务名、键、参数位置复用原有行，保留焦点和展开状态。
	const existing = new Map(previous?.servers.map((server) => [server.name, server]));
	const servers = Object.entries(mcpServers ?? {}).map(([name, value]) => createMcpServer(name, value, existing.get(name)));
	return { root, servers };
}

function mcpServerValue(server: McpServerDraft) {
	const duplicates: McpIssue[] = [];
	if ("raw" in server) return { value: server.raw, duplicates };
	const value = { ...server.config };
	if (server.args) value.args = server.args.map(({ value }) => value);
	for (const field of mcpMapFields) {
		const pairs = server.maps[field];
		if (!pairs) continue;
		const map: McpObject = Object.create(null);
		let duplicate = false;
		for (const { key, value } of pairs) {
			duplicate ||= Object.hasOwn(map, key);
			map[key] = value;
		}
		if (duplicate) duplicates.push({ field, message: "名称不能重复。" });
		value[field] = map;
	}
	return { value, duplicates };
}

/** 只有同名服务或重复键会在转换为 JSON 时丢行。其他校验错误允许切换到源码修复。 */
export function analyzeMcpDraft(draft: McpDraft) {
	const names = Map.groupBy(draft.servers, server => mcpNameKey(server.name));
	const mcpServers: McpObject = Object.create(null);
	const errors = validateMcpConfig(draft.root);
	let serializable = true;
	const servers = draft.servers.map(server => {
		const { value, duplicates } = mcpServerValue(server);
		if (duplicates.length || Object.hasOwn(mcpServers, server.name)) serializable = false;
		mcpServers[server.name] = value;
		const issues = validateMcpServer(server.name, value);
		const conflict = names.get(mcpNameKey(server.name))?.find(other => other !== server);
		if (conflict) issues.push({ field: "name", message: `与 ${conflict.name} 名称冲突，- 与 _ 视为相同。` });
		issues.push(...duplicates);
		return { server, issues };
	});
	const value = serializable ? { ...draft.root, mcpServers } : undefined;
	const valid = !errors.length && servers.every(({ issues }) => !issues.length);
	return { value, servers, errors, valid };
}

export function nextMcpName(draft: McpDraft, base = "new-server"): string {
	const names = new Set(draft.servers.map(({ name }) => mcpNameKey(name)));
	let name = base;
	for (let index = 2; names.has(mcpNameKey(name)); index++) name = `${base}-${index}`;
	return name;
}

export function importMcpServers(content: string): McpServerDraft[] {
	const value = parseMcpConfig(content);
	if (value.mcpServers !== undefined) {
		const draft = createMcpDraft(value);
		if (!draft.servers.length) throw new Error("配置中没有服务。");
		return draft.servers;
	}
	if ("command" in value || "url" in value) return [createMcpServer("new-server", value)];
	throw new Error("未找到 mcpServers、command 或 url。");
}

/** 切换连接方式时只删除另一种连接专属字段，保留通用和未知字段。 */
export function changeMcpTransport(server: EditableMcpServer, remote: boolean): EditableMcpServer {
	const config: McpObject = { ...server.config, type: remote ? "http" : "stdio" };
	const maps = { ...server.maps };
	for (const field of remote ? ["command", "args", "env", "cwd"] : ["url", "headers", "auth", "oauth"]) delete config[field];
	delete maps[remote ? "env" : "headers"];
	config[remote ? "url" : "command"] = "";
	const next: EditableMcpServer = { ...server, config, maps, authMode: "auto" };
	if (remote) delete next.args;
	return next;
}

export function remoteMcpTransport(config: McpObject): boolean {
	return config.type === "http" || config.type === "streamable-http" || (config.type === undefined && typeof config.url === "string");
}

export function mcpServerSummary(server: McpServerDraft): string {
	if ("raw" in server) return "配置需要修复";
	const { config } = server;
	// 参数可能包含密钥，摘要只显示程序，不显示参数和 URL 路径。
	if (remoteMcpTransport(config)) {
		return typeof config.url === "string" && URL.canParse(config.url) ? new URL(config.url).host : "未填写有效地址";
	}
	return typeof config.command === "string" && config.command ? config.command : "未填写启动程序";
}
