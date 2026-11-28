import path from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import type { BashRuntime } from "../request/bash/analysis.ts";
import { isSystemTemporaryDescendant, type RemoteApprovalPaths } from "../request/path.ts";

export function bashExecutionInput({ command, cwd, env }: { command: string; cwd: string; env: Readonly<NodeJS.ProcessEnv> }, remote?: RemoteApprovalPaths) {
	// 工作区助手固定执行 bash --norc。本机解释器和启动参数由 SDK 决定。
	const runtime: BashRuntime = remote ? { bash: true, pathApi: path.posix, isTemporaryPath: remote.isTemporaryPath, mayReadBashrc: false } : {
		bash: /(?:^|[/\\])bash(?:\.exe)?$/iu.test(getShellConfig().shell), pathApi: path, isTemporaryPath: isSystemTemporaryDescendant,
		mayReadBashrc: env.SSH_CLIENT !== undefined || env.SSH2_CLIENT !== undefined,
	};
	return { command, cwd, env, runtime };
}
