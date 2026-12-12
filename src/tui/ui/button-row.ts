import { visibleWidth } from "@earendil-works/pi-tui";

// 按实际显示列记录点击范围，留白和被省略的按钮不响应点击。
export class ButtonRow<T extends string> {
	text = "";
	width = 0;
	private buttons: { from: number; to: number; action: T }[] = [];

	constructor(private limit: number, private gap = 3) {}

	add(label: string, action?: T, reserve = 0) {
		const gap = this.width ? this.gap : 0;
		if (this.width + gap + visibleWidth(label) + reserve <= this.limit) this.append(label, action, gap);
	}

	append(label: string, action?: T, gap = 0) {
		const from = this.width + gap;
		this.text += " ".repeat(gap) + label;
		this.width = from + visibleWidth(label);
		if (action) this.buttons.push({ from, to: this.width, action });
	}

	at(x: number) {
		return this.buttons.find(({ from, to }) => x >= from && x < to)?.action;
	}
}
