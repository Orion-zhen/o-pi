export const containerCommands = ["docker", "podman", "nerdctl"] as const;
export type ContainerCommand = typeof containerCommands[number];

export function containerTarget(authority: string) {
	const command = containerCommands.find(name => authority.startsWith(`${name}@`));
	if (!command) return;
	const container = authority.slice(command.length + 1);
	if (/^[a-zA-Z0-9][\w.-]*$/u.test(container)) return { command, container };
}

export const connections = {
	ssh: { label: "SSH", validAuthority: (value: string) => /^\w[\w.-]*$/u.test(value) },
	wsl: { label: "WSL", validAuthority: (value: string) => /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(value) && !/[. ]$/u.test(value) },
	container: { label: "容器", validAuthority: (value: string) => !!containerTarget(value) },
};

export type RemoteProtocol = keyof typeof connections;
export const remoteProtocols = Object.keys(connections) as RemoteProtocol[];
export const availableRemoteProtocols = (platform: NodeJS.Platform) => remoteProtocols.filter(name => name !== "wsl" || platform === "win32");
