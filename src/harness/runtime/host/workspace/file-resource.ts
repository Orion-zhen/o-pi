import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface FileResource {
	cwd: string;
	path: string;
	version: string;
	mime: string;
	size: number;
}

export const RESOURCE_BLOCK = 64 * 1024;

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
