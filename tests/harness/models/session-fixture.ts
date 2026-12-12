import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { openInteractiveSessionForTest } from "../../helpers/interactive.ts";
import { vi } from "vitest";

export async function saveModelService(dir: string, provider: Record<string, unknown>, providerId = "gateway") {
	await writeFile(path.join(dir, "models.json"), JSON.stringify({ providers: { [providerId]: provider } }), { mode: 0o600 });
}

export async function startModelSession(dir: string, provider: Record<string, unknown>, {
	providerId = "gateway", modelId = "m",
}: { providerId?: string; modelId?: string } = {}) {
	vi.stubEnv("PI_CODING_AGENT_DIR", dir);
	vi.stubEnv("PI_OFFLINE", "1");
	await saveModelService(dir, provider, providerId);
	await writeFile(path.join(dir, "settings.json"), JSON.stringify({
		defaultProvider: providerId, defaultModel: modelId, defaultThinkingLevel: "off",
		compaction: { enabled: false }, retry: { enabled: false },
	}));
	const configs = path.join(dir, "configs");
	await mkdir(configs, { recursive: true });
	for (const name of ["auto-title", "discord-presence"]) await writeFile(path.join(configs, `${name}.jsonc`), '{"enabled":false}');
	const active = await openInteractiveSessionForTest(dir);
	const { services, session } = active.runtime;
	return { services, session, reload: () => active.dispatch({ action: "reload" }), dispose: () => active.dispose() };
}
