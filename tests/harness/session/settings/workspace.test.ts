import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { WorkspaceSettings } from "../../../../src/harness/session/settings/workspace.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-settings-");
preserveEnv("PI_CODING_AGENT_DIR");

it("信任决定控制项目覆盖，两次会话修改个人设置时保留另一方写入的嵌套字段", async () => {
	process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	const work = join(temp.path, "work"), file = join(process.env.PI_CODING_AGENT_DIR, "settings.json");
	await mkdir(process.env.PI_CODING_AGENT_DIR);
	await mkdir(join(work, ".pi"), { recursive: true });
	await writeFile(file, JSON.stringify({ defaultProjectTrust: "ask", cacheWarming: "off", images: { autoResize: false }, custom: "keep" }));
	await writeFile(join(work, ".pi/settings.json"), JSON.stringify({ defaultProjectTrust: "always", cacheWarming: "idle", images: { blockImages: true } }));
	const settings = new WorkspaceSettings(work, false), other = new WorkspaceSettings(work, false);
	expect(settings.getBlockImages()).toBe(false);
	settings.setProjectTrusted(true);
	expect(settings.getBlockImages()).toBe(true);
	expect(settings.getImageAutoResize()).toBe(false);
	expect(settings.getCacheWarmingMode()).toBe("off");
	expect(settings.getDefaultProjectTrust()).toBe("ask");
	settings.setProjectTrusted(false);
	expect(settings.getBlockImages()).toBe(false);
	settings.setBlockImages(true);
	other.setImageAutoResize(true);
	await Promise.all([settings.flush(), other.flush()]);
	expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ images: { autoResize: true, blockImages: true }, custom: "keep" });
	await settings.reload();
	expect(settings.getImageAutoResize()).toBe(true);
});
