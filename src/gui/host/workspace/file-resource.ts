import { RESOURCE_BLOCK, type FileResource } from "../../../harness/runtime/host/workspace/file-resource.ts";
import { isRemoteLocation } from "../../../harness/workspace/remote/connections/target.ts";
import type { PreviewSource } from "../../../harness/workspace/filesystem/contracts/native.ts";
import { openPreviewFile } from "../../../harness/workspace/filesystem/platform/node/preview-file.ts";
import { localFilePath } from "../../../harness/runtime/host/workspace/worktree.ts";

function byteRange(value: string, size: number): [number, number] | undefined {
	const match = /^bytes=(\d*)-(\d*)$/.exec(value);
	if (!match || (!match[1] && !match[2])) return;
	const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
	const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return;
	return [start, end];
}

/** Web 和 Electron 共用有背压的读取，每个分段均核验同一文件版本。 */
export async function fileResourceResponse(resource: FileResource | null, request: Request, readRemote: PreviewSource["read"]): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
	request.signal.throwIfAborted();
	const changed = () => new Response("文件已变化，请刷新预览。", { status: 409 });
	if (!resource) return changed();
	let handle: Pick<PreviewSource, "read" | "close">;
	if (isRemoteLocation(resource.cwd)) {
		handle = { read: readRemote, async close() {} };
	} else {
		const source = await openPreviewFile(await localFilePath(resource.cwd, resource.path), request.signal);
		if (!source) return changed();
		if (source.version !== resource.version) { await source.close(); return changed(); }
		handle = source;
	}
	let closing: Promise<void> | undefined;
	const close = () => closing ??= handle.close();
	try {
		const headers = new Headers({
			"Content-Type": resource.mime, "Accept-Ranges": "bytes", "Cache-Control": "no-store",
			"ETag": `"${resource.version}"`, "X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin",
		});
		const rangeHeader = request.headers.get("range");
		const range = rangeHeader === null ? undefined : byteRange(rangeHeader, resource.size);
		if (rangeHeader !== null && !range) {
			await close();
			headers.set("Content-Range", `bytes */${resource.size}`);
			return new Response(null, { status: 416, headers });
		}
		let position = range?.[0] ?? 0;
		const end = range?.[1] ?? resource.size - 1;
		headers.set("Content-Length", String(end - position + 1));
		if (range) headers.set("Content-Range", `bytes ${position}-${end}/${resource.size}`);
		const status = range ? 206 : 200;
		if (request.method === "HEAD") { await close(); return new Response(null, { status, headers }); }
		const reading = new AbortController();
		const signal = AbortSignal.any([request.signal, reading.signal]);
		let abort: () => void;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				abort = () => { controller.error(request.signal.reason); void close(); };
				request.signal.addEventListener("abort", abort, { once: true });
				if (request.signal.aborted) abort();
			},
			async pull(controller) {
				try {
					request.signal.throwIfAborted();
					const bytes = await handle.read(position, Math.min(RESOURCE_BLOCK, end - position + 1), signal);
					if (!bytes.length)
						throw new Error("文件在读取期间发生变化，请刷新预览。");
					position += bytes.length;
					if (closing) return;
					controller.enqueue(bytes);
					if (position > end) {
						request.signal.removeEventListener("abort", abort);
						await close(); controller.close();
					}
				} catch (error) {
					request.signal.removeEventListener("abort", abort);
					if (!closing) controller.error(error);
					await close();
				}
			},
			async cancel() { reading.abort(); request.signal.removeEventListener("abort", abort); await close(); },
		});
		return new Response(body, { status, headers });
	} catch (error) { await close(); throw error; }
}
