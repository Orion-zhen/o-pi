export type ShellName = "bash" | "powershell";

/** 首项是工作区的出厂默认 Shell。 */
export function workspaceShells(platform: NodeJS.Platform): readonly [ShellName, ...ShellName[]] {
	return platform === "win32" ? ["powershell", "bash"] : ["bash"];
}
