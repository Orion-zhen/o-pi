import type { ClientAction } from "../../protocol/actions.ts";
import type { ClientPanel } from "../../protocol/panels.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import { isEditableTool } from "../../harness/tools/defaults/types.ts";
import { toolStatus } from "../../client/tool-status.ts";
import { commands } from "../commands/catalog.ts";
import type { Choice } from "../ui/choices.ts";
import type { PopupContent } from "../ui/popup.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { shortcuts } from "./help.ts";
import { modelSelector, scopedModelSelector, thinkingSelector } from "./model-selector.ts";
import { usageText } from "./usage.ts";

export type Menu = ClientPanel
	| { kind: "model"; query?: string } | { kind: "tools" | "auth" | "import" | "help" }
	| { kind: "settings"; category?: "mcp" }
	| { kind: "thinking" } | { kind: "scoped-models"; focus?: string };

export function menuContent(
	panel: Menu, snapshot: SessionSnapshot, { send, insert }: Workbench, submenu: (panel: Menu) => void,
): PopupContent {
	const action = (label: string, operation: ClientAction): Choice => ({ label, run: () => send(operation) });
	const link = (label: string, menu: Menu, value: string, detail: string): Choice =>
		({ label, value, detail, run: () => submenu(menu) });
	const { settings, model } = snapshot;
	switch (panel.kind) {
		case "model": return {
			...modelSelector(snapshot, send, link("登录模型服务…", { kind: "auth" }, "›", "通过 API Key 或 OAuth 添加模型服务")),
			...(panel.query && { initialSearch: panel.query }),
			manage: (focus?: string) => submenu({ kind: "scoped-models", ...(focus && { focus }) }),
		};
		case "scoped-models": return { ...scopedModelSelector(snapshot, send), ...(panel.focus && { initialId: panel.focus }) };
		case "thinking": return thinkingSelector(snapshot, send, link("选择模型…", { kind: "model" }, "›", "请先选择模型"));
		case "tools": return {
			title: "工具开关", search: "筛选工具或说明", multiple: true,
			...(snapshot.toolDefaultsChanged && { save: { label: "保存默认", run: () => send({ action: "persistTools" }) } }),
			choices: snapshot.tools.filter(isEditableTool).map(({ name, enabled, description }) => ({
				...action(name, { action: "tool", name, enabled: !enabled }), checked: enabled, description,
			})),
		};
		case "settings": {
			const mcp = new Map<string, boolean>();
			for (const { mcpServer, available } of snapshot.tools) {
				if (mcpServer) mcp.set(mcpServer.name, available || mcp.get(mcpServer.name) === true);
			}
			if (panel.category === "mcp") return {
				title: "MCP 服务", search: "筛选服务", multiple: true,
				choices: [...mcp].map(([name, checked]) => ({ ...action(name, { action: "mcpServers", names: [name], enabled: !checked }), checked })),
			};
			const setting = (label: string, checked: boolean, changes: Extract<ClientAction, { action: "settings" }>["changes"],
				detail: string, value = checked ? "开启" : "关闭"): Choice =>
				({ ...action(label, { action: "settings", changes }), checked, value, detail });
			const queue = (label: string, key: "steering_mode" | "follow_up_mode", detail: string) => {
				const all = settings[key] === "all";
				return setting(label, all, { [key]: all ? "one-at-a-time" : "all" }, detail, all ? "全部" : "逐条");
			};
			const { compaction, images } = settings;
			return {
				title: "会话设置", search: "筛选设置", multiple: true,
				choices: [
					setting("自动压缩", compaction.enabled, { "compaction.enabled": !compaction.enabled },
						"上下文接近上限时，将较早的消息整理为摘要。"),
					setting("自动缩放图片", images.auto_resize, { "images.auto_resize": !images.auto_resize },
						"发送给模型之前，缩小超出尺寸限制的图片。"),
					setting("屏蔽图片", images.block_images, { "images.block_images": !images.block_images },
						"阻止图片内容进入模型上下文。"),
					queue("引导消息", "steering_mode", "模型工作时，逐条或一次性发送排队的引导消息。"),
					queue("跟进消息", "follow_up_mode", "当前回复结束后，逐条或一次性发送排队的跟进消息。"),
					link("工具开关…", { kind: "tools" }, `${toolStatus(snapshot).toolCount} 个可用`, "设置当前会话可用的工具，按 Ctrl+S 可保存为默认。"),
					link("模型服务…", { kind: "auth" }, `${snapshot.providers.filter(p => p.authenticated).length} 个已配置`, "通过 API Key 或 OAuth 登录，或退出已配置的服务。"),
					link("模型…", { kind: "model" }, model?.id ?? "选择模型", "更换当前模型，也可按 Ctrl+L 打开选择器。"),
					link("常用模型…", { kind: "scoped-models" }, `${snapshot.scopedModels.length} 个`, "编辑 Ctrl+P 切换的模型及顺序，按 Ctrl+S 保存。"),
					link("思考级别…", { kind: "thinking" }, snapshot.thinking, "调整当前模型的思考强度，也可按 Shift+Tab 循环切换。"),
					...(mcp.size ? [link("MCP 服务…", { kind: "settings", category: "mcp" }, `${mcp.size} 个服务`, "按服务启用或停用 MCP 工具。")] : []),
					{ ...action("重载配置", { action: "reload" }), value: "↻", detail: "重新读取配置文件和扩展。" },
				],
			};
		}
		case "auth": {
			const choices: Choice[] = [];
			for (const { id, name, apiKey, oauth, authenticated } of snapshot.providers) {
				const login = (type: "oauth" | "api_key", method: string) => ({
					...action(name, { action: "login", provider: id, type }), id: id + "/" + type,
					description: method + (authenticated ? "  · 已配置" : ""), detail: id + "  ·  " + (authenticated ? "更新登录凭据" : "登录模型服务"),
				});
				if (apiKey) choices.push(login("api_key", "API Key"));
				if (oauth) choices.push(login("oauth", "OAuth"));
				if (authenticated) choices.push({ ...action("退出登录  " + name, { action: "logout", provider: id }), id: id + "/logout", detail: id });
			}
			return { title: "模型服务", search: "筛选服务或登录方式", choices };
		}
		case "help": return {
			title: "快捷键与命令",
			text: shortcuts, search: "筛选命令 · 选中后填入输入框",
			choices: commands(snapshot.commands).map(({ label, description }) => ({
				label, description, run: () => insert(label === "/export" ? "/export jsonl" : label + " "),
			})),
		};
		case "system": return { title: "系统提示词", text: panel.text };
		case "import": return { title: "导入会话", field: { placeholder: "JSONL 路径", submit: path => {
			if (path.trim()) send({ action: "import", path: path.trim() });
		} } };
		case "usage": return { title: "用量", preferredWidth: 96, text: usageText(panel.value) };
	}
}
