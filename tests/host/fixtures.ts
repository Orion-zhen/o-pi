import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, expect } from "vitest";
import type { ProviderConfig } from "../../src/harness/models/config/schema.ts";
import type { AppClient } from "../../src/host/client.ts";
import type { HostEvent } from "../../src/protocol/events.ts";
import { preserveEnv, setTestHome, useTempDir } from "../helpers/lifecycle.ts";
import { readDialogs } from "./read-snapshot.ts";

export function useHostHome(prefix: string, folder = "agent") {
	const home = useTempDir(prefix);
	preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "TMPDIR", "TEMP", "TMP");
	beforeEach(() => {
		setTestHome(home.path);
		process.env.PI_CODING_AGENT_DIR = join(home.path, folder);
		process.env.PI_OFFLINE = "1";
	});
	return {
		get path() { return home.path; },
		get agentDir() { return join(home.path, folder); },
	};
}

export function writeModel(agentDir: string, baseUrl: string, name: string, options: ProviderConfig) {
	const provider = { baseUrl, api: "openai-completions", apiKey: "fixture", ...options };
	return writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { [name]: provider } }), { mode: 0o600 });
}

export async function isolateTemp(home: string) {
	const tmp = join(home, "tmp");
	await mkdir(tmp);
	process.env.TMPDIR = process.env.TEMP = process.env.TMP = tmp;
}

export async function disableBackground(agentDir: string) {
	const configs = join(agentDir, "configs");
	await mkdir(configs, { recursive: true });
	for (const name of ["auto-title", "discord-presence"]) await writeFile(join(configs, `${name}.jsonc`), '{"enabled":false}');
}

export function requireWriteApproval(agentDir: string) {
	return writeFile(join(agentDir, "configs", "approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
}

export function recordEvents(client: AppClient) {
	const events: HostEvent[] = [];
	client.subscribe(event => events.push(event));
	return events;
}

export async function singleDialog(client: AppClient) {
	await expect.poll(() => readDialogs(client)).toHaveLength(1);
	const [dialog] = readDialogs(client);
	if (!dialog) throw new Error("等待中的对话框已消失");
	return dialog;
}

export function sessionFile(client: AppClient) {
	const file = client.selected?.file;
	if (!file) throw new Error("缺少会话文件");
	return file;
}

export function expectMissing(file: string) {
	return expect(readFile(file), file).rejects.toMatchObject({ code: "ENOENT" });
}
