import { connections, remoteProtocols, type RemoteProtocol } from "./registry.ts";

export interface RemoteTarget {
	readonly protocol: RemoteProtocol;
	readonly authority: string;
	readonly path: string;
}

export function formatRemoteLocation({ protocol, authority, path }: RemoteTarget): string {
	return `${protocol}://${authority}${path && !path.startsWith("/") ? ":" : ""}${path}`;
}

export function remoteCliArgs(target: RemoteTarget, cwd = target.path): string[] {
	return [`--${target.protocol}`, connections[target.protocol].formatCli(target.authority, cwd)];
}

export const locationProtocol = (cwd: string) => remoteProtocols.find(protocol => cwd.startsWith(`${protocol.name}://`));
export const isRemoteLocation = (cwd: string) => locationProtocol(cwd) !== undefined;

// 保留远端路径原文，不按 URL 解码或折叠 ..。
export function remoteLocation(cwd: string): RemoteTarget | undefined {
	const protocol = locationProtocol(cwd);
	if (!protocol) return;
	const target = protocol.parseLocation(cwd.slice(protocol.name.length + 3));
	if (!target) throw new Error(`无效 ${protocol.name.toUpperCase()} 工作区。`);
	return target;
}
