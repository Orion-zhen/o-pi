import type { PromptFileSelection } from "../../system-prompt/project-context.ts";
import type { ConfigDefinition } from "../../config/loader.ts";
import type path from "node:path";
import type { ProjectResourceRequest } from "../../../remote-worker/protocol.ts";
import { PROJECT_RESOURCE_MAX_BYTES, type ProjectText } from "../../project-resources/text.ts";
import type { SshSession } from "./session.ts";
import { readRemoteAbsolutePath } from "./path.ts";

export function sshProjectResources(session: SshSession, paths: typeof path) {
	function projectText(value: unknown): ProjectText {
		if (!value || typeof value !== "object" || !("content" in value && typeof value.content === "string" && "path" in value)) {
			throw new Error("Invalid SSH project resource");
		}
		return { content: value.content, path: readRemoteAbsolutePath(value.path, paths) };
	}

	async function records<T>(request: ProjectResourceRequest, decode: (value: unknown) => T, add: (record: T) => void) {
		// JSON 转义最多将内容扩展六倍，另留出文件路径和字段空间。
		const { bytes } = await session.collect(request, 7 * PROJECT_RESOURCE_MAX_BYTES, undefined, chunk => {
			add(decode(JSON.parse(chunk.toString())));
		});
		if (bytes.length) throw new Error("Incomplete SSH project resource");
	}

	async function texts(request: ProjectResourceRequest) {
		const files: ProjectText[] = [];
		await records(request, projectText, file => files.push(file));
		return files;
	}

	function toolNames(value: unknown): string[] {
		if (!Array.isArray(value) || !value.every((name): name is string => typeof name === "string")) throw new Error("Invalid SSH project tool defaults");
		return value;
	}

	async function optionalText(request: ["project-config", string]) {
		const { bytes, value } = await session.collect(request, PROJECT_RESOURCE_MAX_BYTES);
		if (value !== null) return { path: readRemoteAbsolutePath(value, paths), content: bytes.toString() };
	}

	return {
		configProject: (definition: ConfigDefinition) => optionalText(["project-config", definition.fileName]),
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
			records(["prompt-templates", process.platform === "win32"], projectText, add),
		projectAgents: (add: (file: ProjectText | string) => void) =>
			records(["project-agents"], value => typeof value === "string" ? value : projectText(value), add),
	};
}
