import { expect, it } from "vitest";
import { readSshDraft, removeSshHost, sshHostMove, updateSshHost, writeSshDraft } from "../../../../../src/gui/frontend/features/ssh/ssh-draft.ts";

it("编辑第二条 IdentityFile 时保留第一条和手写配置", () => {
	const content = '# 全局\r\nInclude conf.d/*\r\n\r\nHost dev-* !dev-old\r\n\tIdentityFile="~/.ssh/first key"\r\n\tidentityfile  ~/.ssh/second  # 备用密钥\r\n\r\nMatch final\r\n\tUser alice';
	const draft = readSshDraft(content);
	const host = draft.sections.find((section) => section.kind === "host");
	if (!host || host.kind !== "host") throw new Error("缺少 Host 段");
	const changed = updateSshHost(draft, host.id, (item) => ({
		...item, lines: item.lines.map((line, index) => index === 1 && line.kind === "directive" ? { ...line, value: "~/.ssh/backup" } : line),
	}));
	expect(writeSshDraft(changed)).toBe(content.replace("~/.ssh/second", "~/.ssh/backup"));
});

it("调整 Host 匹配顺序时不跨越 Match，删除主机时保留独立注释", () => {
	const content = "Host dev\n    # 本机配置说明\n    User alice\n\nHost *\n    User guest\nMatch final\n    LogLevel INFO\nHost spare\n";
	const draft = readSshDraft(content);
	const dev = draft.sections[0];
	const index = draft.sections.findIndex((section) => section.kind === "host" && section.pattern === "*");
	const wildcard = draft.sections[index];
	if (dev?.kind !== "host" || wildcard?.kind !== "host") throw new Error("缺少 Host 段");
	expect(sshHostMove(draft, wildcard, index, 1)).toBeUndefined();
	const move = sshHostMove(draft, wildcard, index, -1);
	if (!move) throw new Error("无法移动 Host 段");
	const moved = move();
	expect(writeSshDraft(moved)).toBe("Host *\n    User guest\n\nHost dev\n    # 本机配置说明\n    User alice\nMatch final\n    LogLevel INFO\nHost spare\n");
	expect(writeSshDraft(removeSshHost(moved, dev.id))).toBe("Host *\n    User guest\n\n    # 本机配置说明\nMatch final\n    LogLevel INFO\nHost spare\n");
});
