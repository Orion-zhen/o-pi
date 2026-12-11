import readTool from "./read-tool.json" with { type: "json" };

const role = "<role>You are an agent working with the user toward their goals. You ALWAYS respond in user's language.</role>";
const modelSection = (model: string) => `<model>\nYou are powered by the model ${model} (provider: fixture).\n</model>`;
const cwd = (workspace: string, os: string) => `<cwd>\nDate: 2026-01-02\nOS: ${os}\nWorkspace: ${workspace}\n</cwd>`;
const policy = (extra = "") => `<tool_policy>
- Use the narrowest suitable tool.
- Parallelize independent tool calls. Sequence dependent calls.
- Retrieve again only if context is incomplete or stale.${extra}
</tool_policy>`;
const project = (changed: boolean) => `<project_context>\n<file path="AGENTS.md">\nPROJECT_${changed ? "BETA" : "ALPHA"}\n</file>\n</project_context>`;
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const done = { role: "assistant", content: "done" };
export const fixtureOS = () => ({ linux: "Linux", win32: "Windows", darwin: "macOS" } as Partial<Record<NodeJS.Platform, string>>)[process.platform] ?? process.platform;

// 五次 HTTP 请求的固定预期。只由测试传入会话 ID、工作区和平台，不调用提示词或模型适配代码。
export function expectedRequests(model: string, sessionId: string, workspace: string, os: string) {
	const tool = (name: string) => ({ type: "function", function: { name, description: name,
		parameters: { type: "object", required: ["value"], properties: { value: { type: "string" } } } } });
	const probe = tool("probe");
	const extra = tool("extra");
	const probePolicy = (changed: boolean) => policy("\n- Use probe only for its declared purpose." + (changed ? "\n- Use extra only for its declared purpose." : ""));
	const system = (changed: boolean) => ({ role: "system", content: [role, modelSection(model), cwd(workspace, os), probePolicy(changed), project(changed)].join("\n\n") });
	const first = [user("probe now")];
	const callback = [...first,
		{ role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "probe", arguments: '{"value":"sample"}' } }] },
		{ role: "tool", content: "ok", tool_call_id: "call-1" }];
	const unchanged = [...callback, done, user("unchanged")];
	const updates = model === "patch" ? [{ role: "system", tools: [extra] }, { role: "system",
		content: `Updated system prompt section "tool_policy":\n\n${probePolicy(true)}\n\nUpdated system prompt section "project_context":\n\n${project(true)}` }] : [];
	const changed = [...unchanged, done, ...updates, user("changed")];
	return [first, callback, unchanged, changed, [...changed, done, user("resumed")]].map((turn, i) => {
		const flatUpdate = model === "flat" && i >= 3;
		return { model, messages: [system(flatUpdate), ...turn], tools: flatUpdate ? [probe, extra] : [probe],
			stream: true, prompt_cache_key: sessionId, prompt_cache_retention: "24h", stream_options: { include_usage: true },
			store: false, max_completion_tokens: 4096 };
	});
}

function branchSections(model: string, workspace: string, changed: boolean) {
	return { preamble: role, model: modelSection(model), cwd: cwd(workspace, fixtureOS()),
			tool_policy: policy(), append_system_prompt: "<append_system_prompt>\nPERSONAL_APPEND\n</append_system_prompt>", project_context: project(changed) };
}

export const expectedBranchPrompt = (model: string, workspace: string) => ["SYSTEM_ALPHA", ...Object.values(branchSections(model, workspace, false))].join("\n\n");

// 同一组指令和模型能力，改用 tree.jsonl 的 edited 分支与真实 read 声明。
export function expectedBranchRequests(model: string, workspace: string) {
	const patch = model === "patch";
	const sectionUpdate = (name: string, value: string) => `Updated system prompt section "${name}":\n\n${value}`;
	const callback = [
		{ role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "read", arguments: '{"path":"input.txt"}' } }] },
		{ role: "tool", tool_call_id: "call-1", content: '<read path="input.txt" lines="1-1/1">\nBRANCH_READ_RESULT\n</read>' },
	];
	return [0, 1, 2, 3].map(turn => {
		const sections = branchSections(model, workspace, !patch && turn === 3);
		return { model, stream: true, store: false, prompt_cache_key: "old-session", prompt_cache_retention: "24h", stream_options: { include_usage: true },
			fixture_option: "shared", tools: [readTool], messages: [
				{ role: "system", content: ["SYSTEM_ALPHA", ...(patch ? [] : Object.values(sections))].join("\n\n") },
				{ role: "user", content: "EDITED_QUESTION" },
				...(patch ? [{ role: "system", content: Object.entries(sections).map(([name, value]) => sectionUpdate(name, value)).join("\n\n") }] : []),
				user("PERSONAL_TEMPLATE read the file"), ...(turn >= 1 ? callback : []), ...(turn >= 2 ? [done, user("continue")] : []),
				...(turn === 3 ? [done, ...(patch ? [{ role: "system", content: sectionUpdate("project_context", project(true)) }] : []), user("updated instructions")] : []),
			] };
	});
}
