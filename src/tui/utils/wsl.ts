import { readFileSync } from "node:fs";

export function isWSL(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
	if (platform !== "linux") {
		return false;
	}

	if (env.WSL_DISTRO_NAME || env.WSL_INTEROP || env.WSLENV) {
		return true;
	}

	try {
		const release = readFileSync("/proc/version", "utf-8");
		return /microsoft|wsl/i.test(release);
	} catch {
		return false;
	}
}
