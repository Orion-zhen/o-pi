import { Spacer, truncateToWidth, VStack, type Component } from "@earendil-works/pi-tui";
import { ButtonRow } from "../ui/button-row.ts";
import { bold } from "../ui/theme.ts";
import type { Action, Workbench } from "./workbench.ts";

const logo = [
	[" ▄████▄ ", "█████▄ ", "▀▀ "],
	["██▀  ▀██", "██  ▀██", "██ "],
	["██▄  ▄██", "██  ▄██", "██ "],
	[" ▀████▀ ", "█████▀ ", "▀█▄"],
	["        ", "██     ", "   "],
] as const;

export function welcome({ theme: { accent, teal, muted }, activate }: Workbench) {
	function centered(draw: (row: ButtonRow<Action>) => void): Component {
		let row: ButtonRow<Action>, left: number;
		return {
			invalidate() {},
			render(width) {
				row = new ButtonRow(Infinity, 1);
				draw(row);
				left = Math.max(0, Math.floor((width - row.width) / 2));
				return [" ".repeat(left) + truncateToWidth(row.text, width - left, "")];
			},
			handleMouse({ type, button, x }) {
				if (type !== "click" || button !== "left") return;
				const action = row.at(x - left);
				if (!action) return;
				activate(action);
				return { handled: true };
			},
		};
	}
	const link = (key: string, title: string) => " " + bold(key) + muted(" " + title) + " ";
	return new VStack([
		{ component: new Spacer(0), grow: 1 },
		...logo.map(([o, p, i], index) => centered(row => row.add(accent(o) + "  " + p + "  " + (index === 0 ? teal(i) : i)))),
		new Spacer(),
		centered(row => {
			row.add(link(accent("/resume"), "会话"), "sessions");
			row.add(link(accent("/model"), "模型"), "model");
			row.add(link(accent("/tools"), "工具"), "tools");
		}),
		{ component: centered(row => {
			row.add(link(teal("@"), "引用文件"), "file");
			row.add(link(teal("Ctrl+R"), "输入历史"), "history");
			row.add(link(teal("F1"), "帮助"), "help");
		}), visible: ({ height }) => height >= 16 },
		{ component: new Spacer(0), grow: 2 },
	]);
}
