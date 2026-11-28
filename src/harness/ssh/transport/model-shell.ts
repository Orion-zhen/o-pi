import { Check } from "typebox/value";
import { shellResultSchema } from "../../shell-tools/output-schema.ts";
import type { ModelShellRequest } from "./protocol.ts";
import type { SshSession } from "./session.ts";

export function modelShellClient(session: SshSession) {
	return async ({ command, cwd, timeout, limits, environment }: Omit<ModelShellRequest, "live">, signal?: AbortSignal, onUpdate?: (text: string) => void) => {
		let chunks: Buffer[] = [];
		let size = 0;
		const update = onUpdate && (() => {
			onUpdate(Buffer.concat(chunks).toString());
			chunks = [];
			size = 0;
		});
		await session.request(["model-shell", { command, cwd, timeout, limits, environment, live: Boolean(update) }],
			bytes => {
				size += bytes.length;
				// 模型摘要和结构化正文各自最多 1 MiB，另留出 JSON 转义与元数据空间。
				if (size > 16 * 1024 * 1024) throw new Error("Oversized remote shell preview");
				chunks.push(bytes);
			}, signal, update);
		const result: unknown = JSON.parse(Buffer.concat(chunks).toString());
		if (!Check(shellResultSchema, result)) throw new Error("Invalid remote shell result");
		return result;
	};
}
