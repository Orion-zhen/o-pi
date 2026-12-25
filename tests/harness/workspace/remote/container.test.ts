import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { formatRemoteLocation, remoteLocation } from "../../../../src/harness/workspace/remote/connections/target.ts";
import { prepareRemoteSessionDir, readRemoteSessionTarget } from "../../../../src/harness/workspace/remote/session-state/directory.ts";
import { openRemoteWorkspace } from "../../../../src/harness/workspace/remote/workspace.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const profile = useTempDir("opi-container-");
preserveEnv("PATH");

it("同名容器按容器命令隔离会话，恢复时保留完整地址", async () => {
	const dirs = new Set<string>();
	for (const command of ["docker", "podman", "nerdctl"]) {
		const url = `container://${command}@dev-1/项目 A`;
		const target = remoteLocation(url);
		if (!target) throw new Error(url);
		const dir = await prepareRemoteSessionDir(profile.path, target);
		dirs.add(dir);
		expect(formatRemoteLocation(readRemoteSessionTarget(profile.path, dir))).toBe(url);
	}
	expect(dirs.size).toBe(3);
});

it("容器地址只接受支持的命令和单个容器名或 ID", () => {
	for (const input of ["dev", "docker1", "other@dev", "docker@", "docker@--help", "docker@a@b", "podman@..", "nerdctl@a\\b"]) {
		expect(() => remoteLocation(`container://${input}`)).toThrow();
	}
});

it.skipIf(process.platform === "win32")("只执行 exec -i，空路径打开 WORKDIR，显式路径仍由 worker 解析", async () => {
	const workdir = path.join(profile.path, "app");
	await mkdir(workdir);
	const worker = fileURLToPath(new URL("../../../../src/remote-worker/main.ts", import.meta.url));
	await writeFile(path.join(profile.path, "podman"), `#!/bin/sh
[ "$*" = "exec -i abc123 opi-remote-worker" ] || exit 1
export HOME="$(dirname "$0")"
cd "$HOME/app" || exit 1
exec bun "${worker}"
`, { mode: 0o755 });
	process.env.PATH = `${profile.path}${path.delimiter}${process.env.PATH}`;
	const target = { protocol: "container", authority: "podman@abc123" } as const;
	for (const [input, root] of [["", workdir], ["~", profile.path], ["~/app", workdir]] as const) {
		const workspace = await openRemoteWorkspace({ ...target, path: input });
		onTestFinished(workspace.dispose);
		expect(workspace.target).toEqual({ ...target, path: root });
	}
});
