import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { WorkerProcess } from "../../client/session.ts";
import { containerTarget } from "../registry.ts";

const environment = [
	"PATH", "HOME", "USER", "USERPROFILE", "SystemRoot", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "LANG", "LC_ALL",
	"XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "SSH_AUTH_SOCK",
	"DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS", "DOCKER_TLS_VERIFY", "DOCKER_API_VERSION",
	"CONTAINER_HOST", "CONTAINER_CONNECTION", "CONTAINERD_ADDRESS", "CONTAINERD_NAMESPACE",
];
const configPaths = [
	"DOCKER_CONFIG", "DOCKER_CERT_PATH", "CONTAINER_SSHKEY", "CONTAINERS_CONF", "CONTAINERS_CONF_OVERRIDE",
	"CONTAINERS_STORAGE_CONF", "PODMAN_CONNECTIONS_CONF", "NERDCTL_TOML",
];

export function launch(authority: string): WorkerProcess {
	const target = containerTarget(authority);
	if (!target) throw new Error("无效容器地址。");
	const { command, container } = target;
	const env = Object.fromEntries(environment.map(name => [name, process.env[name]]));
	// 子代理从宿主会话目录启动，配置路径按主进程的工作目录固定。
	for (const name of configPaths) {
		const file = process.env[name];
		if (file) env[name] = resolve(file);
	}
	return {
		env,
		child: spawn(command, ["exec", "-i", container, "opi-remote-worker"], { env, stdio: "pipe", windowsHide: true }),
		label: "Container",
		spawnError: error => "code" in error && error.code === "ENOENT" ? `Container command not found: ${command}` : error.message,
		exitMessage: (_code, stderr) => stderr,
	};
}
