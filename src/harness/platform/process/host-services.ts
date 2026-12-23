export interface AgentOutput {
	stdout(data: Uint8Array): void;
	stderr(data: Uint8Array): void;
	error(error: Error): void;
	close(code: number | null): void;
}

export type AgentSignal = "SIGTERM" | "SIGKILL";

export interface HostServices {
	spawnAgent(cwd: string, env: NodeJS.ProcessEnv, output: AgentOutput): (signal: AgentSignal) => void;
	resolveProxy(url: string, signal?: AbortSignal): Promise<string | undefined>;
}

// 仅 Desktop 安装宿主能力，Web 保留原有运行时。
export let hostServices: HostServices | undefined;

export function setHostServices(services: HostServices): void {
	hostServices = services;
}
