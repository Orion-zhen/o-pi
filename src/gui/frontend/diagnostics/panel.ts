import { diagnosticKinds, diagnosticScopes, diagnosticText, errorSummary, type GuiDiagnostic } from "../../shared/diagnostics/diagnostics.ts";

function element<T extends keyof HTMLElementTagNameMap>(tag: T, text: string) {
	const node = document.createElement(tag);
	node.textContent = text;
	return node;
}

/** 位于 React 根节点之外，组件树卸载后仍能阅读和复制。 */
export function showDiagnostic(value: GuiDiagnostic): (status: string, detail?: string) => void {
	let panel = document.getElementById("gui-diagnostics");
	if (!panel) {
		panel = document.createElement("section");
		panel.id = "gui-diagnostics";
		panel.setAttribute("aria-label", "界面异常诊断");
		panel.append(element("h2", "界面发生异常"), element("p", "后台任务可能仍在运行，请勿重复发送。保留最近 10 条异常，分享诊断前请检查敏感信息。"));
		document.body.prepend(panel);
	}
	if (value.kind === "react-root" || value.kind === "startup") panel.dataset.fatal = "true";
	const record = document.createElement("article");
	const heading = element("h3", `${diagnosticKinds[value.kind]} / ${diagnosticScopes[value.scope]}`);
	const message = element("p", errorSummary(value.message));
	message.setAttribute("role", "alert");
	const detail = document.createElement("details");
	const diagnosis = diagnosticText(value);
	const pre = element("pre", diagnosis);
	detail.append(element("summary", "错误详情"), pre);
	const receipt = element("p", "正在记录诊断…");
	const copy = element("button", "复制诊断信息");
	copy.type = "button";
	copy.addEventListener("click", async () => {
		try {
			await navigator.clipboard.writeText(pre.textContent);
			copy.textContent = "已复制诊断信息";
		} catch {
			copy.textContent = "复制失败，请展开详情手动选择诊断文本";
		}
	});
	record.append(heading, message, copy, receipt, detail);
	panel.append(record);
	const records = panel.querySelectorAll("article");
	if (records.length > 10) records.item(0).remove();
	return (status, extra = status) => {
		receipt.textContent = status;
		pre.textContent = `${diagnosis}\n${extra}`;
	};
}
