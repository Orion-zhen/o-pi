import { Command, Option } from "commander";
import { availableRemoteProtocols, containerCommands, type RemoteProtocol } from "../harness/workspace/remote/connections/registry.ts";

export function parseTuiArgs(args: readonly string[]) {
	const command = new Command("opi")
		.description("启动 opi 全屏终端界面")
		.option("--cwd <PATH>", "本机目录或远程工作区地址", process.cwd());
	const protocols = availableRemoteProtocols(process.platform);
	const options = {
		ssh: new Option("--ssh <HOST[:PATH]>", "连接 SSH 主机，默认打开远端启动目录"),
		wsl: new Option("--wsl <DISTRO[:PATH]>", "连接 WSL 发行版，默认打开远端启动目录"),
		container: new Option("--container <COMMAND@CONTAINER[:PATH]>", `通过 ${containerCommands.join("、")} 连接运行中的容器，默认打开容器工作目录`),
	};
	for (const name of protocols) {
		command.addOption(options[name].conflicts(["cwd", ...protocols.filter(other => other !== name)]));
	}
	command.option("--agent-dir <PATH>", "配置目录，优先于 PI_CODING_AGENT_DIR")
		.helpOption("-h, --help", "显示帮助")
		.parse(args, { from: "user" });
	const values = command.opts<{ cwd: string; agentDir?: string } & Partial<Record<RemoteProtocol, string>>>();
	const { cwd, agentDir } = values;
	if (agentDir === "") command.error("配置目录不能为空。");
	const protocol = protocols.find(name => values[name] !== undefined);
	return { cwd: protocol ? `${protocol}://${values[protocol]}` : cwd, agentDir };
}
