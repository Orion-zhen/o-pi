import { posix } from "node:path";
import type { ProjectResourceRequest } from "../../../remote-worker/protocol.ts";
import { PROJECT_RESOURCE_MAX_BYTES, type ProjectText } from "../../prompt-resources/project-text.ts";
import type { SshSession } from "./session.ts";

function projectText(value: unknown): ProjectText {
	if (typeof value !== "object" || value === null || !("content" in value && typeof value.content === "string")
		|| !("path" in value && typeof value.path === "string" && posix.isAbsolute(value.path)) || value.path.includes("\0")) {
		throw new Error("Invalid SSH project resource");
	}
	return { content: value.content, path: value.path };
}

export function sshProjectResources(session: SshSession) {
	async function records<T>(request: ProjectResourceRequest, decode: (value: unknown) => T, add: (record: T) => void) {
		// JSON 转义最多将内容扩展六倍，另留出文件路径和字段空间。
		const { bytes } = await session.collect(request, 7 * PROJECT_RESOURCE_MAX_BYTES, undefined, chunk => {
			add(decode(JSON.parse(chunk.toString())));
		});
		if (bytes.length) throw new Error("Incomplete SSH project resource");
	}

	async function texts(op: "project-instructions" | "skill-headers") {
		const files: ProjectText[] = [];
		await records([op], projectText, file => files.push(file));
		return files;
	}

	return {
		instructions: () => texts("project-instructions"),
		skillHeaders: () => texts("skill-headers"),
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
