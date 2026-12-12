import type { ModuleConfigId } from "../../../shared/config/modules.ts";

export interface ConfigField {
	path: string;
	type?: "model" | "thinking" | "profile" | "searchProviders" | "radio";
	enabledBy?: string;
	optionLabels?: Record<string, string>;
}
interface ConfigGroup {
	title: string;
	fields: ConfigField[];
	disclosure?: { title: string; fields: ConfigField[] };
}
const field = (path: string, type?: ConfigField["type"]): ConfigField =>
	({ path, ...(type ? { type } : {}) });

export const moduleGroups: Record<ModuleConfigId, ConfigGroup[]> = {
	notices: [
		{ title: "会话提示", fields: [field("resources"), field("models"), field("mcp"), field("telemetry")] },
		{ title: "用量提示", fields: [field("cache_misses"), field("cache_warming"), field("compaction_costs")],
			disclosure: { title: "提示阈值", fields: [
				field("thresholds.cache_miss_noise_tokens"), field("thresholds.cache_miss_tokens"),
				field("thresholds.cache_miss_cost_usd"), field("thresholds.cache_idle_seconds"), field("thresholds.display_cost_usd"),
			] } },
		{ title: "会话提醒", fields: [field("approval.enabled"), { path: "approval.silent", enabledBy: "approval.enabled" },
			field("completed.enabled"), { path: "completed.silent", enabledBy: "completed.enabled" }] },
	],
	tools: [{ title: "工具选择", fields: [field("default_tools"), field("shell.windows"), field("codemode.inline_budget"), field("codemode.max_workers"), field("codemode.max_output_tokens")] }],
	model: [
		{ title: "模型行为", fields: [field("http_idle_timeout_seconds")] },
		{ title: "失败重试", fields: [field("retry.enabled"), field("retry.max_retries"), field("retry.base_delay_seconds")] },
	],
	resources: [{ title: "项目资源", fields: [
		{ path: "default_project_trust", type: "radio", optionLabels: { ask: "询问", always: "总是信任", never: "从不信任" } },
		field("enable_skill_commands"), field("skills"), field("prompts"),
	] }],
	autoTitle: [{ title: "自动标题", fields: [
		field("enabled"), field("model", "model"),
		field("thinking_level", "thinking"), field("max_messages"),
	] }],
	shellTools: [{ title: "终端执行", fields: [
		field("default_timeout_seconds"), field("python_venv_paths"), field("shell_path"), field("shell_command_prefix"),
		field("environment.inherit"), field("environment.expose_pi_session_file"),
	] }],
	fileTools: [{ title: "文件访问", fields: [
		field("ignored_path"), field("blocked_path"),
		field("ignore.piignore"), field("ignore.gitignore"),
		field("ignore.git_tracked_files_bypass"),
		field("limits.read_outline_symbols"),
	] }],
	webTools: [
		{ title: "网络代理", fields: [
			field("network.proxy.enabled"),
			...[field("network.proxy.http_proxy"), field("network.proxy.https_proxy"), field("network.proxy.socks5_proxy")]
				.map((item) => ({ ...item, enabledBy: "network.proxy.enabled" })),
		] },
		{ title: "网页搜索", fields: [
			field("websearch.default_results"), field("websearch.include_domains"), field("websearch.exclude_domains"),
		] },
		{ title: "搜索引擎", fields: [field("websearch.primary_providers", "searchProviders")] },
		{ title: "网页读取", fields: [
			{ ...field("webfetch.media.mode", "radio"), optionLabels: { auto: "自动", on: "开启", off: "关闭" } },
			field("webfetch.cookies.enabled"),
			{ ...field("webfetch.cookies.blacklist"), enabledBy: "webfetch.cookies.enabled" },
		] },
	],
	approvalGate: [
		{ title: "权限审批", fields: [field("enabled"), field("ui.timeout_seconds"), field("ui.non_interactive", "radio")] },
		{ title: "AI 辅助审批", fields: [
			field("ai_review.enabled"), field("ai_review.model", "model"), field("ai_review.thinking_level", "thinking"),
			field("ai_review.auto_apply_seconds"),
			field("ai_review.max_turns"), field("ai_review.max_tool_calls"),
		] },
		{ title: "工具默认权限", fields: [
			field("tools.shell.default_action", "radio"), field("tools.write.default_action", "radio"), field("tools.edit.default_action", "radio"),
			field("tools.webfetch.default_action", "radio"),
		] },
	],
	subagent: [
		{ title: "默认配置", fields: [field("default_model", "model"), field("default_thinking_level")] },
		{ title: "任务执行", fields: [
			field("max_concurrency"), field("timeout_seconds"),
		] },
	],
	lsp: [{ title: "代码智能", fields: [
		field("enabled"), field("diagnostics.enabled"),
		field("diagnostics.min_severity", "radio"),
		field("grep.workspace_symbols"), field("exclude_paths"),
		field("request_timeout_seconds"),
	] }],
	discordPresence: [{
		title: "Discord 状态", fields: [field("enabled"), { ...field("profile", "profile"), enabledBy: "enabled" }],
		disclosure: { title: "高级选项", fields: [field("application_id"), field("update_interval_seconds"), field("retry_interval_seconds")] },
	}],
};
