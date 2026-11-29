import { parseSshAddress } from "../../harness/ssh/target.ts";

// 本地标识始终是绝对路径。SSH 标识保留 POSIX 路径原文，不按 URL 解码或折叠 ..。
export const isSshLocation = (cwd: string) => cwd.startsWith("ssh://");

export function sshLocation(cwd: string) {
	if (!isSshLocation(cwd)) return undefined;
	const target = parseSshAddress(cwd.slice("ssh://".length), "workspace");
	if (!target) throw new Error("无效 SSH 工作区。");
	return target;
}
