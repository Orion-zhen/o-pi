import type { BoundAction } from "../../protocol/actions.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import { isEditableTool } from "../../harness/tools/defaults/types.ts";
import { toolStatus } from "../../client/tool-status.ts";
import { commands } from "../commands/catalog.ts";
import type { Choice } from "../ui/choices.ts";
import type { MenuContent } from "../ui/popup.ts";
import type { Workbench } from "../workbench/workbench.ts";
import { shortcuts } from "./help.ts";
import { modelSelector, scopedModelSelector, thinkingSelector } from "./model-selector.ts";

export type Menu =
	| { kind: "model"; query?: string } | { kind: "tools" | "auth" | "help" }
	| { kind: "settings"; category?: "mcp" }
	| { kind: "thinking" } | { kind: "scoped-models"; focus?: string };

// 宿主每次投影都重新生成目录和命令数组。只比较当前菜单用到的字段。
export function menuData(panel: Menu, snapshot: SessionSnapshot) {
	const { model, models, scopedModels, defaultModel, thinking, tools, providers } = snapshot;
	switch (panel.kind) {
		case "model": return [model, models, scopedModels, defaultModel];
		case "scoped-models": return [model, models, scopedModels, defaultModel, snapshot.modelScopeChanged];
		case "thinking": return [model, thinking, defaultModel.thinking];
		case "tools": return [tools, snapshot.toolDefaultsChanged];
		case "settings": return panel.category === "mcp" ? [tools] : [tools, snapshot.modelTools, snapshot.settings, model, thinking, providers, scopedModels];
		case "auth": return providers;
		case "help": return snapshot.commands;
	}
}

export function menuContent(
	panel: Menu, snapshot: SessionSnapshot, { send, insert }: Workbench, submenu: (panel: Menu) => void,
): MenuContent {
	const toggle = (label: string, checked: boolean, operation: BoundAction): Choice =>
		({ kind: "toggle", label, checked, run: () => send(operation) });
	const link = (label: string, menu: Menu, value: string, detail: string): Choice =>
		({ kind: "action", label, value, detail, run: () => submenu(menu) });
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
			kind: "menu", title: "工具开关", search: "筛选工具或说明",
			...(snapshot.toolDefaultsChanged && { save: { label: "保存默认", run: () => send({ action: "persistTools" }) } }),
			choices: snapshot.tools.filter(isEditableTool).map(({ name, enabled, description }) => ({
				...toggle(name, enabled, { action: "tool", name, enabled: !enabled }), description,
			})),
		};
		case "settings": {
			const mcp = new Map<string, boolean>();
			for (const { mcpServer, available } of snapshot.tools) {
				if (mcpServer) mcp.set(mcpServer.name, available);
			}
			if (panel.category === "mcp") return {
				kind: "menu", title: "MCP 服务", search: "筛选服务",
				choices: [...mcp].map(([name, checked]) => toggle(name, checked, { action: "mcpServers", names: [name], enabled: !checked })),
			};
			const setting = (label: string, checked: boolean, changes: Extract<BoundAction, { action: "settings" }>["changes"],
				detail: string, value = checked ? "开启" : "关闭"): Choice =>
				({ ...toggle(label, checked, { action: "settings", changes }), value, detail });
			const queue = (label: string, key: "steering_mode" | "follow_up_mode", detail: string) => {
				const all = settings[key] === "all";
				return setting(label, all, { [key]: all ? "one-at-a-time" : "all" }, detail, all ? "全部" : "逐条");
			};
			const { compaction, images } = settings;
			return {
				kind: "menu", title: "会话设置", search: "筛选设置",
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
					{ kind: "action", label: "重载配置", run: () => send({ action: "reload" }), value: "↻", detail: "重新读取配置文件和扩展。" },
				],
			};
		}
		case "auth": {
			const choices: Choice[] = [];
			for (const { id, name, apiKey, oauth, authenticated } of snapshot.providers) {
				const login = (type: "oauth" | "api_key", method: string): Choice => ({
					kind: "action", label: name, run: () => send({ action: "login", provider: id, type }), id: id + "/" + type,
					description: method + (authenticated ? "  · 已配置" : ""), detail: id + "  ·  " + (authenticated ? "更新登录凭据" : "登录模型服务"),
				});
				if (apiKey) choices.push(login("api_key", "API Key"));
				if (oauth) choices.push(login("oauth", "OAuth"));
				if (authenticated) choices.push({
					kind: "action", label: "退出登录  " + name, id: id + "/logout", detail: id,
					run: () => send({ action: "logout", provider: id }),
				});
			}
			return { kind: "menu", title: "模型服务", search: "筛选服务或登录方式", choices };
		}
		case "help": return {
			kind: "menu", title: "快捷键与命令",
			text: shortcuts, search: "筛选命令 · 选中后填入输入框",
			choices: commands(snapshot.commands).map(({ label, value, description }) => ({
				kind: "action", label, description, run: () => insert(value === "/export" ? "/export jsonl" : value + " "),
			})),
		};
	}
}
