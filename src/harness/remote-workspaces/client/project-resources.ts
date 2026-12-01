import type { PromptFileSelection } from "../../system-prompt/project-context.ts";
import type { ConfigDefinition } from "../../config/loader.ts";
import type path from "node:path";
import type { ProjectResourceRequest } from "../protocol.ts";
import { PROJECT_RESOURCE_MAX_BYTES, type ProjectText } from "../../project-resources/text.ts";
import type { RemoteSession } from "./session.ts";
import { readRemoteAbsolutePath } from "./path.ts";

export function remoteProjectResources(session: RemoteSession, paths: typeof path) {
	function projectText(value: unknown): ProjectText {
		if (!value || typeof value !== "object" || !("content" in value && typeof value.content === "string" && "path" in value)) {
			throw new Error("Invalid remote project resource");
		}
		return { content: value.content, path: readRemoteAbsolutePath(value.path, paths) };
	}

	// JSON 转义最多将内容扩展六倍，另留出文件路径和字段空间。
	const recordLimit = 7 * PROJECT_RESOURCE_MAX_BYTES;

	async function texts(request: ProjectResourceRequest) {
		const files: ProjectText[] = [];
		await session.records(request, recordLimit, value => files.push(projectText(value)));
		return files;
	}

	function toolNames(value: unknown): string[] {
		if (!Array.isArray(value) || !value.every((name): name is string => typeof name === "string")) throw new Error("Invalid remote project tool defaults");
		return value;
	}

	return {
		async configProject(definition: ConfigDefinition) {
			const { bytes, value } = await session.collect(["project-config", definition.fileName], PROJECT_RESOURCE_MAX_BYTES);
			if (value !== null) return { path: readRemoteAbsolutePath(value, paths), content: bytes.toString() };
		},
		async readToolDefaults() {
			const { bytes } = await session.collect(["project-tool-defaults"], PROJECT_RESOURCE_MAX_BYTES);
			const entries: unknown = JSON.parse(bytes.toString());
			return entries === null ? undefined : toolNames(entries);
		},
		async saveToolDefaults(tools: readonly string[]) {
			const { bytes } = await session.collect(["save-project-tool-defaults", tools], PROJECT_RESOURCE_MAX_BYTES);
			return toolNames(JSON.parse(bytes.toString()));
		},
		promptFiles: (inputs: PromptFileSelection) => texts(["project-prompt", inputs]),
		skillHeaders: () => texts(["skill-headers"]),
		async readSkill(file: string): Promise<Buffer> {
			const { bytes } = await session.collect(["skill-content", file], PROJECT_RESOURCE_MAX_BYTES);
			return bytes;
		},
		promptTemplates: (add: (file: ProjectText) => void) =>
			session.records(["prompt-templates", process.platform === "win32"], recordLimit, value => add(projectText(value))),
		projectAgents: (add: (file: ProjectText | string) => void) =>
			session.records(["project-agents"], recordLimit, value => add(typeof value === "string" ? value : projectText(value))),
	};
}
