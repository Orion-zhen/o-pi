import type { AuthEvent } from "@earendil-works/pi-ai";
import type { DialogResponse } from "../../protocol/actions.ts";
import { RETRY_APPROVAL_REVIEW, type ApprovalContent, type SessionDialog } from "../../protocol/dialogs.ts";
import type { PopupContent } from "../ui/popup.ts";
import { bold, plain, type Theme } from "../ui/theme.ts";

export function authText(event: AuthEvent) {
	switch (event.type) {
		case "auth_url": return [event.instructions, event.url].filter(Boolean).join("\n");
		case "device_code": return `${event.verificationUriComplete ?? event.verificationUri}\n验证码  ${event.userCode}`;
		case "info": return [event.message, ...event.links?.map(link => link.url) ?? []].join("\n");
		case "progress": return event.message;
	}
}

function approvalText(dialog: ApprovalContent, { accent, diff, muted, teal }: Theme) {
	const rows = [muted("目录  ") + plain(dialog.approval.cwd)];
	if (dialog.kind === "shellApproval") {
		const { shell, command, items, environment } = dialog.approval;
		for (const variable of environment) {
			const value = variable.kind === "value" ? plain(variable.value) : muted(variable.kind === "hidden" ? "[隐藏]" : "[移除]");
			rows.push(teal(plain(variable.name)) + "=" + value);
		}
		rows.push("", accent(bold(shell)), plain(command));
		for (const item of items) rows.push("", teal(item.action) + "  " + plain(item.target), muted(plain(item.reason)));
		return rows.join("\n");
	}
	const { tool, detail } = dialog.approval;
	if (tool === "webfetch") {
		rows.push(muted("网址  ") + accent(plain(detail.url)), muted("范围  ") + plain(detail.scope), ...detail.addresses.map(plain));
	} else {
		rows.push(muted("文件  ") + accent(plain(detail.path)), "");
		if (tool === "write") rows.push(plain(detail.content));
		else for (const edit of detail.edits) {
			const before = plain(edit.old).replaceAll("\n", "\n- ");
			const after = plain(edit.new).replaceAll("\n", "\n+ ");
			rows.push(diff(`- ${before}\n+ ${after}`));
		}
	}
	rows.push("", muted("原因  ") + plain(dialog.reason));
	return rows.join("\n");
}

export function dialogContent(dialog: SessionDialog, auth: string, send: (reply: DialogResponse) => void): PopupContent {
	const { id, title } = dialog;
	const token = "stage" in dialog && "token" in dialog.stage ? { token: dialog.stage.token } : {};
	const reply = (value: string | null) => send({ id, value, ...token });
	const cancel = () => reply(null);
	if (!("options" in dialog)) return {
		kind: "field", title: auth ? "登录" : "输入", text: auth ? `${auth}\n${title}` : title, cancel,
		placeholder: dialog.placeholder, secret: dialog.kind === "secret", submit: reply,
	};
	const options = () => dialog.options.map(({ label, value }) => ({ kind: "action" as const, label, run: () => reply(value) }));
	if (dialog.kind === "select") return { kind: "menu", title: "请选择", text: title, choices: options(), cancel };
	const { stage } = dialog;
	if (stage.kind === "instruction") return { kind: "field", title, cancel, placeholder: "拒绝理由或后续指示", submit: reply };
	if (stage.kind === "prompting") return {
		kind: "field", title: "sudo", text: stage.account, cancel, secret: true, placeholder: stage.retry ? "请重新输入密码" : "密码", submit: reply,
	};
	if (stage.kind === "waiting" || stage.kind === "submitted") return { kind: "text", title, text: "等待 sudo 认证…", cancel };
	const { review } = stage;
	const choices = options();
	if (review?.kind === "unavailable" && review.retryable) choices.push({ kind: "action", label: "重试审查", run: () => reply(RETRY_APPROVAL_REVIEW) });
	const text = (theme: Theme) => {
		const details: string[] = [];
		if (dialog.deadline) details.push(theme.warning(`${new Date(dialog.deadline).toLocaleTimeString()} 超时`));
		if (review?.kind === "running") details.push(theme.teal("正在审查…"));
		if (review?.kind === "unavailable") details.push(review.retryable ? theme.warning("审查失败：") + plain(review.error) : theme.warning("审查暂不可用"));
		if (review?.kind === "ready") {
			const decision = review.decision === "allow" ? theme.good(bold("建议允许")) : theme.danger(bold("建议拒绝"));
			const auto = review.end ? theme.warning(` · ${new Date(review.end).toLocaleTimeString()} 自动执行`) : "";
			details.push(decision + auto + "\n" + plain(review.reason));
		}
		details.push(approvalText(dialog, theme));
		return details.join("\n\n");
	};
	return { kind: "menu", title, text, choices, cancel };
}
