import { connections, remoteProtocols, type RemoteProtocol } from "./registry.ts";

export interface RemoteTarget {
	readonly protocol: RemoteProtocol;
	readonly authority: string;
	readonly path: string;
}

export function formatRemoteLocation({ protocol, authority, path }: RemoteTarget): string {
	return `${protocol}://${authority}${path && !path.startsWith("/") ? ":" : ""}${path}`;
}

export const locationProtocol = (cwd: string) => remoteProtocols.find(name => cwd.startsWith(`${name}://`));
export const isRemoteLocation = (cwd: string) => locationProtocol(cwd) !== undefined;

// 保留远端路径原文，不按 URL 解码或折叠 ..。
export function remoteLocation(cwd: string): RemoteTarget | undefined {
	const protocol = locationProtocol(cwd);
	if (!protocol) return;
	const value = cwd.slice(protocol.length + 3);
	const end = value.search(/[:/]/u);
	const authority = end < 0 ? value : value.slice(0, end);
	const path = end < 0 ? "" : value.slice(value[end] === ":" ? end + 1 : end);
	const { validAuthority, label } = connections[protocol];
	if (!validAuthority(authority) || /[\0\r\n]/u.test(path)) throw new Error(`无效 ${label} 工作区。`);
	return { protocol, authority, path };
}
