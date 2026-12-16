import { visibleWidth } from "@earendil-works/pi-tui";
import { bold, type Theme } from "../ui/theme.ts";

export function shortcuts(theme: Theme, width: number): string {
	const compact = width < 56;
	const rows = [
		["Enter", compact ? "发送" : "发送或引导", "Alt+Enter", compact ? "跟进" : "排队跟进"],
		[compact ? "Ctrl+J" : "Shift+Enter", compact ? "换行" : "换行或 Ctrl+J", "Alt+↑", compact ? "取回" : "取回排队消息"],
		["Tab", "补全", "@", "引用路径"],
		["Ctrl+R", "输入历史", "Ctrl+X", compact ? "复制" : "复制选区或回复"],
		["Ctrl+V", "粘贴图片", "Backspace", compact ? "删图" : "文首删除末图"],
		["Ctrl+L", "选择模型", "Ctrl+P", "切换模型"],
		["Shift+Tab", compact ? "思考等级" : "切换思考等级", "Ctrl+T", "显示思考"],
		["Ctrl+O", "工具输出", "Ctrl+↑/↓", "跳转提问"],
		["PgUp/Dn", "翻页", "Ctrl+Shift+F", "搜索对话"],
		["Ctrl+B", "开关侧栏", "F6", "切换焦点"],
		["Esc Esc", "打开分支", "/", "搜索侧栏"],
		["Esc", "取消或暂停", "Ctrl+C", "强制停止"],
		["Esc", compact ? "暂停中停止" : "暂停中再按停止", "Ctrl+C ×2", "空闲时退出"],
	] as const;
	return rows.map(([key, label, other, action]) => {
		const left = theme.accent(bold(key.padEnd(compact ? 10 : 13))) + label;
		const right = theme.teal(bold(other.padEnd(compact ? 13 : 14))) + action;
		const column = Math.floor(width / 2);
		return left + (column < 22 ? "\n" : " ".repeat(column - visibleWidth(left))) + right;
	}).join("\n");
}
