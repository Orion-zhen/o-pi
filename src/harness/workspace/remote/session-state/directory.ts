import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isRemoteSessionCwd } from "./cwd.ts";
import { connections, remoteProtocols, type RemoteProtocol } from "../connections/registry.ts";
import type { RemoteTarget } from "../connections/target.ts";
import { isFullyQualifiedPath } from "../../../platform/storage/paths.ts";

const markerFile = (protocol: RemoteProtocol) => path.join(".pi", `${protocol}-target.json`);

const protocolDirectory = (protocol: RemoteProtocol) => `${protocol}-workspaces`;
export const remoteSessionRoot = (agentDir: string, protocol: RemoteProtocol) => path.resolve(agentDir, protocolDirectory(protocol));

export function sessionProtocol(agentDir: string, dir: string) {
	const root = path.dirname(path.dirname(dir));
	return remoteProtocols.find(protocol => isRemoteSessionCwd(root, remoteSessionRoot(agentDir, protocol)));
}

export function remoteSessionStorageKey({ protocol, authority, path: root }: RemoteTarget): string {
	return path.join(protocolDirectory(protocol), authority, `--${root.replace(/^\//u, "").replace(/[/\\:]/gu, "-")}--`);
}

export function readRemoteSessionTarget(agentDir: string, dir: string): RemoteTarget {
	const protocol = sessionProtocol(agentDir, dir);
	if (!protocol) throw new Error(`无效远程会话目录：${dir}`);
	const { label, validAuthority } = connections[protocol];
	const record: unknown = JSON.parse(readFileSync(path.join(dir, markerFile(protocol)), "utf8"));
	const invalid = `无效 ${label} 会话目录：${dir}`;
	if (!Array.isArray(record) || record.length !== 2) throw new Error(invalid);
	const [authority, root] = record;
	if (typeof authority !== "string" || !validAuthority(authority)) throw new Error(invalid);
	if (typeof root !== "string" || /[\0\r\n]/u.test(root)) throw new Error(invalid);
	if (!isFullyQualifiedPath(root, path.posix) && !isFullyQualifiedPath(root, path.win32)) throw new Error(invalid);
	const target = { protocol, authority, path: root };
	if (!isRemoteSessionCwd(path.resolve(agentDir, remoteSessionStorageKey(target)), dir)) throw new Error(invalid);
	return target;
}

export async function prepareRemoteSessionDir(agentDir: string, target: RemoteTarget): Promise<string> {
	const dir = path.resolve(agentDir, remoteSessionStorageKey(target));
	const marker = markerFile(target.protocol);
	const parent = path.dirname(dir);
	const record = JSON.stringify([target.authority, target.path]);
	if (!existsSync(dir)) {
		await mkdir(parent, { recursive: true, mode: 0o700 });
		const staged = await mkdtemp(path.join(parent, ".init-"));
		try {
			await mkdir(path.join(staged, ".pi"), { mode: 0o700 });
			await writeFile(path.join(staged, marker), record, { mode: 0o600 });
			// 原子发布目录和归属记录，避免并发启动时两个目标占用同一个 SDK 目录名。
			try { await rename(staged, dir); }
			catch (error) { if (!existsSync(path.join(dir, marker))) throw error; }
		} finally { await rm(staged, { recursive: true, force: true }); }
	}
	if (await readFile(path.join(dir, marker), "utf8") !== record) {
		const hint = target.protocol === "ssh" ? ` Use a different SSH alias for ${target.authority}:${target.path}.` : ` Target: ${target.authority}:${target.path}`;
		throw new Error(`${target.protocol.toUpperCase()} workspace directory name collision: ${dir}.${hint}`);
	}
	return dir;
}
