import path from "node:path";
import { expect, it } from "vitest";
import { connections, availableRemoteProtocols } from "../../../src/harness/remote-workspaces/connections/registry.ts";
import { formatRemoteLocation, remoteCliArgs, remoteLocation } from "../../../src/harness/remote-workspaces/connections/target.ts";
import { prepareRemoteSessionDir, readRemoteSessionTarget } from "../../../src/harness/remote-workspaces/session-state/directory.ts";
import { openRemoteWorkspace } from "../../../src/harness/remote-workspaces/workspace.ts";
import { useTempDir } from "../../helpers/lifecycle.ts";

const profile = useTempDir("opi-wsl-profile-");

it.each(["", "~", "~/项目 A", "repo/link/../app", "/srv/My App:1"])('CLI 和 GUI 传给 worker 的路径保持原样："%s"', root => {
	const target = { protocol: "wsl", authority: "Ubuntu-24.04", path: root } as const;
	expect(connections.wsl.parseCli(root ? `Ubuntu-24.04:${root}` : "Ubuntu-24.04")).toEqual(target);
	expect(remoteLocation(formatRemoteLocation(target))).toEqual(target);
	expect(remoteCliArgs(target)).toEqual(["--wsl", `Ubuntu-24.04:${root}`]);
});

it("发行版名称必须是单个宿主目录名", () => {
	for (const input of [true, "", "../other:/srv/app", "a\\b", "..", "bad\nname", "Ubuntu:repo\nother"]) expect(() => connections.wsl.parseCli(input)).toThrow();
	expect(() => remoteLocation("wsl:///tmp")).toThrow();
});

it("同名发行版和 SSH 主机的会话各自恢复", async () => {
	const target = connections.wsl.parseCli("Ubuntu:/srv/app");
	const dir = await prepareRemoteSessionDir(profile.path, target);
	expect(dir).toBe(path.join(profile.path, "wsl-workspaces", "Ubuntu", "--srv-app--"));
	expect(readRemoteSessionTarget(profile.path, dir)).toEqual(target);
	const ssh = await prepareRemoteSessionDir(profile.path, { ...target, protocol: "ssh" });
	expect(readRemoteSessionTarget(profile.path, ssh).protocol).toBe("ssh");
	expect(await prepareRemoteSessionDir(profile.path, readRemoteSessionTarget(profile.path, dir))).toBe(dir);
});

it("仅 Windows 宿主提供 WSL 连接入口", () => {
	expect(availableRemoteProtocols("win32").map(p => p.name)).toContain("wsl");
	for (const os of ["linux", "darwin"] as const) expect(availableRemoteProtocols(os).map(p => p.name)).toEqual(["ssh"]);
});

it.runIf(process.platform !== "win32")("非 Windows 宿主拒绝显式 WSL 地址", async () => {
	await expect(openRemoteWorkspace(connections.wsl.parseCli("Ubuntu"))).rejects.toThrow(/WSL.*Windows/u);
});

const distro = process.env.OPI_TEST_WSL_DISTRO;
it.runIf(process.platform === "win32" && distro)("通过 wsl.exe 在发行版主目录运行命令，并用解析后的地址重连", async () => {
	if (!distro) throw new Error("Missing OPI_TEST_WSL_DISTRO");
	const ws = await openRemoteWorkspace(connections.wsl.parseCli(`${distro}:~`));
	try {
		expect(ws.platform).toBe("linux");
		const output: Buffer[] = [];
		expect(await ws.shell.execBash("pwd -P", chunk => output.push(chunk))).toEqual({ exitCode: 0 });
		expect(Buffer.concat(output).toString().trimEnd()).toBe(ws.target.path);
		const dir = await prepareRemoteSessionDir(profile.path, ws.target);
		const resumed = await openRemoteWorkspace(readRemoteSessionTarget(profile.path, dir));
		try { expect(resumed.target).toEqual(ws.target); } finally { await resumed.dispose(); }
	} finally { await ws.dispose(); }
}, 30_000);
