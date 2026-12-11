// 五次 HTTP 请求的固定预期。只由测试传入会话 ID、工作区和平台，不调用提示词或模型适配代码。
export function expectedRequests(model: string, sessionId: string, workspace: string, os: string) {
	const tool = (name: string) => ({ type: "function", function: { name, description: name,
		parameters: { type: "object", required: ["value"], properties: { value: { type: "string" } } } } });
	const probe = tool("probe");
	const extra = tool("extra");
	const policy = (changed: boolean) => `<tool_policy>
- Use the narrowest suitable tool.
- Parallelize independent tool calls. Sequence dependent calls.
- Retrieve again only if context is incomplete or stale.
- Use probe only for its declared purpose.${changed ? "\n- Use extra only for its declared purpose." : ""}
</tool_policy>`;
	const project = (changed: boolean) => `<project_context>\n<file path="AGENTS.md">\nPROJECT_${changed ? "BETA" : "ALPHA"}\n</file>\n</project_context>`;
	const system = (changed: boolean) => ({ role: "system", content: `<role>You are an agent working with the user toward their goals. You ALWAYS respond in user's language.</role>

<model>
You are powered by the model ${model} (provider: fixture).
</model>

<cwd>
Date: 2026-01-02
OS: ${os}
Workspace: ${workspace}
</cwd>

${policy(changed)}

${project(changed)}` });
	const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
	const done = { role: "assistant", content: "done" };
	const first = [user("probe now")];
	const callback = [...first,
		{ role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "probe", arguments: '{"value":"sample"}' } }] },
		{ role: "tool", content: "ok", tool_call_id: "call-1" }];
	const unchanged = [...callback, done, user("unchanged")];
	const updates = model === "patch" ? [{ role: "system", tools: [extra] }, { role: "system",
		content: `Updated system prompt section "tool_policy":\n\n${policy(true)}\n\nUpdated system prompt section "project_context":\n\n${project(true)}` }] : [];
	const changed = [...unchanged, done, ...updates, user("changed")];
	return [first, callback, unchanged, changed, [...changed, done, user("resumed")]].map((turn, i) => {
		const flatUpdate = model === "flat" && i >= 3;
		return { model, messages: [system(flatUpdate), ...turn], tools: flatUpdate ? [probe, extra] : [probe],
			stream: true, prompt_cache_key: sessionId, prompt_cache_retention: "24h", stream_options: { include_usage: true },
			store: false, max_completion_tokens: 4096 };
	});
}
