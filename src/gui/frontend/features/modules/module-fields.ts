import type { ModuleConfigId } from "../../../shared/config/modules.ts";

export interface ConfigField {
	path: string;
	type?: "model" | "sessionModel" | "thinking" | "profile" | "searchProviders" | "radio";
	enabledBy?: string;
	optionLabels?: Record<string, string>;
	unit?: string;
}
interface ConfigGroup {
	title: string;
	fields: ConfigField[];
	disclosure?: { title: string; fields: ConfigField[] };
}
const field = (path: string, type?: ConfigField["type"]): ConfigField =>
	({ path, ...(type ? { type } : {}) });
const permission = (tool: string): ConfigField => ({
	path: `tools.${tool}.default_action`, type: "radio", optionLabels: { allow: "允许", ask: "询问", deny: "拒绝" },
});

export const moduleGroups: Record<ModuleConfigId, ConfigGroup[]> = {
	notices: [
		{ title: "会话提醒", fields: [
			field("approval.enabled"), { path: "approval.silent", enabledBy: "approval.enabled" },
			field("completed.enabled"), { path: "completed.silent", enabledBy: "completed.enabled" },
		] },
		{ title: "会话提示", fields: [field("resources"), field("models"), field("mcp"), field("telemetry")] },
		{ title: "用量提示", fields: [field("cache_misses"), field("cache_warming"), field("compaction_costs")],
			disclosure: { title: "提示阈值", fields: [
				field("thresholds.cache_miss_noise_tokens"), field("thresholds.cache_miss_tokens"),
				field("thresholds.cache_miss_cost_usd"), field("thresholds.cache_idle_seconds"), field("thresholds.display_cost_usd"),
			] } },
	],
	model: [
		{ title: "新建会话", fields: [field("default_model", "sessionModel"), field("default_thinking_level"), field("enabled_models")] },
		{ title: "模型请求", fields: [
			field("http_idle_timeout_seconds"), field("retry.enabled"),
			{ path: "retry.max_retries", enabledBy: "retry.enabled" }, { path: "retry.base_delay_seconds", enabledBy: "retry.enabled" },
		] },
	],
	autoTitle: [{ title: "自动标题", fields: [
		field("enabled"), field("model", "model"), field("thinking_level", "thinking"), field("max_messages"),
	] }],
	subagent: [
		{ title: "模型选择", fields: [field("default_model", "model"), field("default_thinking_level")] },
		{ title: "任务执行", fields: [field("max_concurrency"), field("timeout_seconds")] },
	],
	tools: [
		{ title: "工具选择", fields: [
			field("default_tools"), field("extensions"),
			{ path: "shell.windows", type: "radio", optionLabels: { powershell: "PowerShell", bash: "Bash" } },
		] },
		{ title: "Codemode", fields: [
			{ path: "codemode.inline_budget", unit: "token" }, field("codemode.max_workers"), field("codemode.max_output_tokens"),
		] },
	],
	shellTools: [
		{ title: "终端执行", fields: [field("shell_path"), field("shell_command_prefix"), field("default_timeout_seconds")] },
		{ title: "运行环境", fields: [field("python_venv_paths"), field("environment.inherit"), field("environment.expose_pi_session_file")] },
	],
	fileTools: [
		{ title: "文件访问", fields: [field("blocked_path"), field("ignored_path"), field("limits.read_outline_symbols")] },
		{ title: "忽略规则", fields: [
			{ path: "ignore.builtin_profile", type: "radio", optionLabels: { none: "关闭", minimal: "精简", performance: "性能优先" } },
			field("ignore.piignore"), field("ignore.gitignore"), { path: "ignore.git_tracked_files_bypass", enabledBy: "ignore.gitignore" },
		] },
	],
	lsp: [
		{ title: "代码智能", fields: [field("enabled"), field("grep.workspace_symbols"), field("exclude_paths"), field("request_timeout_seconds")] },
		{ title: "代码诊断", fields: [
			field("diagnostics.enabled"),
			{ path: "diagnostics.min_severity", type: "radio", enabledBy: "diagnostics.enabled",
				optionLabels: { error: "错误", warning: "警告", information: "信息", hint: "提示" } },
		] },
	],
	webTools: [
		{ title: "网络代理", fields: [
			field("network.proxy.enabled"),
			...["http_proxy", "https_proxy", "socks5_proxy"].map((key) => ({ path: `network.proxy.${key}`, enabledBy: "network.proxy.enabled" })),
		] },
		{ title: "网页读取", fields: [
			{ path: "webfetch.media.mode", type: "radio", optionLabels: { auto: "按需", on: "开启", off: "关闭" } },
			field("webfetch.cookies.enabled"), { path: "webfetch.cookies.blacklist", enabledBy: "webfetch.cookies.enabled" },
		] },
		{ title: "网页搜索", fields: [
			field("websearch.default_results"), field("websearch.include_domains"), field("websearch.exclude_domains"),
		] },
		{ title: "搜索引擎", fields: [field("websearch.primary_providers", "searchProviders")] },
	],
	resources: [
		{ title: "项目配置", fields: [
			{ path: "default_project_trust", type: "radio", optionLabels: { ask: "询问", always: "总是信任", never: "从不信任" } },
		] },
		{ title: "资源加载", fields: [field("enable_skill_commands"), field("skills"), field("prompts")] },
	],
	approvalGate: [
		{ title: "审批策略", fields: [
			field("enabled"), field("ui.timeout_seconds"),
			{ path: "ui.non_interactive", type: "radio", optionLabels: { block: "阻止", allow: "放行" } },
		] },
		{ title: "默认权限", fields: [permission("shell"), permission("write"), permission("edit"), permission("webfetch")] },
		{ title: "AI 辅助审批", fields: [
			field("ai_review.enabled"), field("ai_review.model", "model"), field("ai_review.thinking_level", "thinking"),
			field("ai_review.auto_apply_seconds"), field("ai_review.max_turns"), field("ai_review.max_tool_calls"),
		] },
	],
	discordPresence: [{
		title: "Discord 状态", fields: [field("enabled"), { path: "profile", type: "profile", enabledBy: "enabled",
			optionLabels: { minimal: "精简", standard: "标准", detailed: "详细" } }],
		disclosure: { title: "状态同步", fields: [field("application_id"), field("update_interval_seconds"), field("retry_interval_seconds")] },
	}],
};
