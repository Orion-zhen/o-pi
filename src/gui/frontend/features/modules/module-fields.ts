import type { ModuleConfigId } from "../../../../protocol/config/modules.ts";

export interface ConfigField<Path extends string = string> {
	path: Path;
	type?: "model" | "thinking" | "profile" | "searchProviders" | "defaultTools";
	enabledBy?: string;
	unit?: string;
}
interface ConfigGroup<Path extends string = string> {
	title: string;
	fields: ConfigField<Path>[];
	disclosure?: { title: string; fields: ConfigField[] };
}

function group<Path extends string>(title: string, fields: (Path | ConfigField<Path>)[], disclosure?: ConfigGroup): ConfigGroup<Path> {
	return { title, fields: fields.map((field) => typeof field === "string" ? { path: field } : field), ...(disclosure && { disclosure }) };
}

function withToggle(prefix: string, ...keys: string[]) {
	const enabledBy = `${prefix}.enabled`;
	return [{ path: enabledBy }, ...keys.map((key) => ({ path: `${prefix}.${key}`, enabledBy }))];
}

export const sessionGroups = [
	group("消息队列", ["steering_mode", "follow_up_mode"]),
	group("图片处理", ["images.auto_resize", "images.block_images"]),
	group("上下文压缩", [
		"compaction.enabled", { path: "compaction.model", type: "model" }, { path: "compaction.thinking_level", type: "thinking" },
		"compaction.reserve_tokens", "compaction.keep_recent_tokens",
	]),
	group("提示词缓存", ["cache_warming"]),
];

export const searchGroupPaths = ["websearch.primary_providers", "websearch.auxiliary_providers"] as const;

export const moduleGroups: Record<ModuleConfigId, ConfigGroup[]> = {
	notices: [
		group("更新提醒", ["pi_sdk_update"]),
		group("会话提醒", [...withToggle("approval", "silent"), ...withToggle("completed", "silent")]),
		group("会话提示", ["resources", "models", "mcp", "telemetry"]),
		group("用量提示", ["cache_misses", "cache_warming", "compaction_costs"], group("提示阈值", [
			"thresholds.cache_miss_noise_tokens", "thresholds.cache_miss_tokens",
			"thresholds.cache_miss_cost_usd", "thresholds.cache_idle_seconds", "thresholds.display_cost_usd",
		])),
	],
	model: [group("模型请求", ["http_idle_timeout_seconds", ...withToggle("retry", "max_retries", "base_delay_seconds")])],
	autoTitle: [group("自动标题", ["enabled", { path: "model", type: "model" }, { path: "thinking_level", type: "thinking" }, "max_messages"])],
	subagent: [
		group("模型选择", [{ path: "default_model", type: "model" }, "default_thinking_level"]),
		group("任务执行", ["max_concurrency", "timeout_seconds"]),
	],
	tools: [
		group("工具选择", [{ path: "default_tools", type: "defaultTools" }, "extensions"]),
		group("Codemode", [{ path: "codemode.inline_budget", unit: "token" }, "codemode.max_workers", "codemode.max_output_tokens"]),
	],
	shellTools: [
		group("终端环境", ["bash_path", "default_timeout_seconds", "python_venv_paths", "environment.inherit", "environment.expose_pi_session_file"]),
	],
	fileTools: [
		group("文件访问", ["blocked_path", "ignored_path", "limits.read_outline_symbols"]),
		group("忽略规则", ["ignore.builtin_profile", "ignore.piignore", "ignore.gitignore",
			{ path: "ignore.git_tracked_files_bypass", enabledBy: "ignore.gitignore" }]),
	],
	lsp: [
		group("代码智能", ["enabled", "grep.workspace_symbols", "exclude_paths", "request_timeout_seconds"]),
		group("代码诊断", withToggle("diagnostics", "min_severity")),
	],
	webTools: [
		group("网络代理", withToggle("network.proxy", "http_proxy", "https_proxy", "socks5_proxy")),
		group("网页读取", ["webfetch.media.mode", ...withToggle("webfetch.cookies", "blacklist")]),
		group("网页搜索", ["websearch.default_results", "websearch.include_domains", "websearch.exclude_domains"]),
		group("搜索引擎", [{ path: searchGroupPaths[0], type: "searchProviders" }]),
	],
	resources: [
		group("项目配置", ["default_project_trust"]),
		group("资源加载", ["enable_skill_commands", "skills", "prompts"]),
	],
	approvalGate: [
		group("审批策略", ["enabled", "ui.timeout_seconds"]),
		group("默认权限", ["shell", "write", "edit", "webfetch"].map((tool) => `tools.${tool}.default_action`)),
		group("AI 辅助审批", [
			"ai_review.enabled", { path: "ai_review.model", type: "model" }, { path: "ai_review.thinking_level", type: "thinking" },
			"ai_review.auto_apply_seconds", "ai_review.max_turns", "ai_review.max_tool_calls",
		]),
	],
	discordPresence: [
		group("Discord 状态", ["enabled", { path: "profile", type: "profile", enabledBy: "enabled" }],
			group("状态同步", ["application_id", "update_interval_seconds", "retry_interval_seconds"])),
	],
};
