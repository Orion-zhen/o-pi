import { Command, Option } from "commander";
import { availableRemoteProtocols } from "../harness/workspace/remote/connections/registry.ts";

export function parseTuiArgs(args: readonly string[], platform = process.platform) {
	const command = new Command("opi")
		.description("启动 opi 全屏终端界面")
		.option("--cwd <PATH>", "本机目录或远程工作区地址", process.cwd())
		.addOption(new Option("--ssh <HOST[:PATH]>", "连接 SSH 主机，默认打开远端主目录").conflicts(["cwd", "wsl"]));
	if (availableRemoteProtocols(platform).some(protocol => protocol.name === "wsl")) {
		command.addOption(new Option("--wsl <DISTRO[:PATH]>", "连接 WSL 发行版，默认打开用户主目录").conflicts("cwd"));
	}
	command.option("--agent-dir <PATH>", "配置目录，优先于 PI_CODING_AGENT_DIR")
		.helpOption("-h, --help", "显示帮助")
		.parse(args, { from: "user" });
	const { cwd, ssh, wsl, agentDir } = command.opts<{ cwd: string; ssh?: string; wsl?: string; agentDir?: string }>();
	if (agentDir === "") command.error("配置目录不能为空。");
	if (ssh !== undefined) return { cwd: `ssh://${ssh}`, agentDir };
	if (wsl !== undefined) return { cwd: `wsl://${wsl}`, agentDir };
	return { cwd, agentDir };
}
