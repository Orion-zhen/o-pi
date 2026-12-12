import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "../../package.json" with { type: "json" };

export function buildInfo() {
	const cwd = fileURLToPath(new URL("../../", import.meta.url));
	const git = spawnSync("git", ["rev-parse", "--verify", "HEAD"], { cwd, encoding: "utf8", windowsHide: true });
	const dependencies = Object.keys(manifest.dependencies).sort().map((name) => {
		const file = path.join(cwd, "node_modules", name, "package.json");
		const { version }: { version: string } = JSON.parse(readFileSync(file, "utf8"));
		return { name, version };
	});
	return {
		commit: git.status === 0 ? git.stdout.trim() : null,
		builtAt: new Date().toISOString(),
		dependencies,
	};
}
