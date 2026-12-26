import type { WebHttpBodyReader, WebHttpHeaders, WebHttpResponse } from "./types.ts";

export interface DownloadBudget {
	remaining: number;
}

type ResponseBodyReadResult =
	| { status: "success"; bytes: Uint8Array }
	| { status: "failed"; code: "RESPONSE_TOO_LARGE" | "ABORTED" | "CONNECTION_FAILED"; message: string };

/** 网络和 Cookie 操作都可能在取消后才结束。读取正文时同时关闭流。 */
export async function waitWithSignal<T>(signal: AbortSignal, start: () => Promise<T>, reader?: WebHttpBodyReader): Promise<T> {
	signal.throwIfAborted();
	const stopped = Promise.withResolvers<never>();
	const abort = () => {
		stopped.reject(signal.reason);
		if (reader) cancelBody(reader);
	};
	signal.addEventListener("abort", abort, { once: true });
	try { return await Promise.race([start(), stopped.promise]); }
	finally { signal.removeEventListener("abort", abort); }
}

/** 下载前检查声明的大小，下载时另按实际字节数限流。 */
export async function readLimitedResponseBody(
	response: WebHttpResponse,
	{ budget, signal, onProgress }: {
		budget: DownloadBudget;
		onProgress?: (receivedBytes: number) => void;
		signal: AbortSignal;
	},
): Promise<ResponseBodyReadResult> {
	const maxBytes = budget.remaining;
	function tooLarge(resource: { cancel(): Promise<void> } | null): ResponseBodyReadResult {
		cancelBody(resource);
		return { status: "failed", code: "RESPONSE_TOO_LARGE", message: `response exceeded ${maxBytes} bytes.` };
	}
	if (signal.aborted) {
		cancelBody(response.body);
		return { status: "failed", code: "ABORTED", message: errorMessage(signal.reason) };
	}
	const expected = responseContentLength(response.headers);
	if (expected !== undefined && expected > maxBytes) return tooLarge(response.body);
	if (!response.body) return { status: "success", bytes: new Uint8Array() };

	const reader = response.body.getReader();
	try {
		return await waitWithSignal<ResponseBodyReadResult>(signal, async () => {
			const chunks: Uint8Array[] = [];
			while (true) {
				const { done, value } = await reader.read();
				signal.throwIfAborted();
				if (done) break;
				budget.remaining -= value.byteLength;
				if (budget.remaining < 0) return tooLarge(reader);
				chunks.push(value);
				onProgress?.(maxBytes - budget.remaining);
			}
			const bytes = new Uint8Array(maxBytes - budget.remaining);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.byteLength;
			}
			return { status: "success", bytes };
		}, reader);
	} catch (error) {
		return { status: "failed", code: signal.aborted ? "ABORTED" : "CONNECTION_FAILED", message: errorMessage(error) };
	}
}

export function cancelBody(resource: { cancel(): Promise<void> } | null): void {
	if (resource === null) return;
	try {
		void resource.cancel().catch(() => undefined);
	} catch {
		// 清理失败不覆盖主结果。
	}
}

export function responseMimeType(headers: WebHttpHeaders): string {
	return headers.get("content-type")?.replace(/;.*/s, "").trim().toLowerCase() ?? "";
}

export function responseContentLength(headers: WebHttpHeaders): number | undefined {
	const value = headers.get("content-length");
	if (value === null) return undefined;
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
