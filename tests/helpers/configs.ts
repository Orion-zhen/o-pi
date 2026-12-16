import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function writeConfigs(root: string, modules: Partial<Record<"session" | "model" | "resources" | "tools" | "notices", object>>) {
	const dir = join(root, "configs");
	await mkdir(dir, { recursive: true });
	for (const [name, value] of Object.entries(modules)) await writeFile(join(dir, name + ".jsonc"), JSON.stringify(value));
}
