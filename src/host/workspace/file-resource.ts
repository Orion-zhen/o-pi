import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { PreviewSource } from "../../harness/workspace/filesystem/contracts/native.ts";
import { localWorktree, type Worktree } from "../../harness/workspace/worktree.ts";

export interface FileResource {
	cwd: string;
	path: string;
	version: string;
	mime: string;
	size: number;
}

export const RESOURCE_BLOCK = 64 * 1024;
export type ResourceRead = PreviewSource["read"];
type ResourceMetadata = Pick<FileResource, "version" | "size" | "mime">;
/** 本机文件在响应进程打开一次。远端路径留在宿主，每段读取重新核对令牌。 */
export type AuthorizedFile = FileResource | (ResourceMetadata & { remote: true });

export async function openVersionedPreview(tree: Worktree, resource: FileResource, signal: AbortSignal) {
	const { source } = await tree.openPreview(resource.path, signal);
	if (source?.version === resource.version) return source;
	await source?.close();
	return null;
}

export async function openResource(resource: AuthorizedFile, signal: AbortSignal, read: ResourceRead): Promise<Pick<PreviewSource, "read" | "close"> | null> {
	if ("remote" in resource) return { read, async close() {} };
	return openVersionedPreview(localWorktree(resource.cwd), resource, signal);
}

/** 每个客户端独立签名，刷新同一版本时令牌不变，不保留文件或授权缓存。 */
export class FileResources {
	private readonly key = randomBytes(32);
	sign(resource: FileResource): string {
		const payload = Buffer.from(JSON.stringify(resource)).toString("base64url");
		const signature = createHmac("sha256", this.key).update(payload).digest("base64url");
		return `${payload}.${signature}`;
	}
	resolve(token: string, cwd: string): FileResource {
		const [payload, signature, extra] = token.split(".");
		if (!payload || !signature || extra !== undefined) throw new Error("无效文件授权。");
		const expected = createHmac("sha256", this.key).update(payload).digest();
		const actual = Buffer.from(signature, "base64url");
		if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("无效文件授权。");
		// 签名验证后仅解析本进程生成的描述，不接受调用方自行声明的路径或类型。
		const resource = JSON.parse(Buffer.from(payload, "base64url").toString()) as FileResource;
		if (resource.cwd !== cwd) throw new Error("工作区已切换，请刷新后重试。");
		return resource;
	}
}
