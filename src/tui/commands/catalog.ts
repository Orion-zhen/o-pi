import type { SessionSnapshot } from "../../harness/runtime/presentation/protocol/state.ts";
import { line } from "../ui/theme.ts";

const descriptions = new Map([
	["model", "选择模型"], ["scoped-models", "管理常用模型和顺序"], ["export", "导出 JSONL"],
	["tools", "选择工具"], ["system", "查看系统提示词"], ["stats", "查看会话统计"], ["telemetry", "查看遥测"],
]);

export function commands(items: SessionSnapshot["commands"]) {
	return [{ name: "panel", description: "开关面板" }, ...items].map(({ name, description }) => ({
		label: "/" + name, value: "/" + name, description: descriptions.get(name) ?? line(description),
	}));
}
