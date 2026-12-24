import { FILE_HEADER_SIZE } from "../../../harness/platform/media/file-content.ts";
import { isRemoteLocation } from "../../../harness/workspace/remote/connections/target.ts";
import { parseGuiConfig } from "../../../protocol/config/parse-preferences.ts";
import type { GuiConfigDocument } from "../../../protocol/config/preferences.ts";
import { GUI_BACKGROUNDS } from "../../shared/theme.ts";

export type AndroidBridge = Pick<MessagePort, "addEventListener" | "removeEventListener" | "postMessage">;

declare global {
	interface Window { opiAndroid?: AndroidBridge }
}

type AndroidRequest =
	| DirectoryRequest | FileRequest
	| { kind: "ready" | "pause" | "attach" | "notifications" }
	| { kind: "appearance"; dark: boolean; background: string }
	| { kind: "external"; url: string }
	| { kind: "pin"; path: string }
	| { kind: "menu"; cwd: string; path: string }
	| { kind: "release"; id: number };

export type AndroidCommand =
	| { kind: "new" }
	| { kind: "workspace"; path: string }
	| { kind: "session"; id: string; path: string }
	| { kind: "view"; id: number }
	| { kind: "share"; files: number[]; text: string };

type DirectoryRequest = { kind: "directory" };
type FileRequest = { kind: "resolve"; id: number; cwd: string };
type PathResult = { kind: "path"; id?: number } & ({ path: string | null } | { error: string });

export function androidRequest(bridge: AndroidBridge, request: AndroidRequest) {
	bridge.postMessage(JSON.stringify(request));
}

export function listenAndroid(bridge: AndroidBridge, run: (command: AndroidCommand) => void) {
	const receive = (event: MessageEvent<string>) => {
		const command = JSON.parse(event.data) as AndroidCommand | PathResult;
		if (command.kind !== "path") run(command);
	};
	bridge.addEventListener("message", receive);
	androidRequest(bridge, { kind: "ready" });
	return () => {
		androidRequest(bridge, { kind: "pause" });
		bridge.removeEventListener("message", receive);
	};
}

export function requestPath(bridge: AndroidBridge, request: DirectoryRequest): Promise<string | null>;
export function requestPath(bridge: AndroidBridge, request: FileRequest, signal: AbortSignal): Promise<string>;
export async function requestPath(bridge: AndroidBridge, request: DirectoryRequest | FileRequest, signal?: AbortSignal) {
	signal?.throwIfAborted();
	const id = request.kind === "resolve" ? request.id : undefined;
	const { promise, resolve, reject } = Promise.withResolvers<string | null>();
	const abort = () => reject(signal?.reason);
	const receive = ({ data }: MessageEvent<string>) => {
		const result = JSON.parse(data) as AndroidCommand | PathResult;
		if (result.kind !== "path" || result.id !== id) return;
		if ("error" in result) reject(new Error(result.error));
		else resolve(result.path);
	};
	bridge.addEventListener("message", receive);
	signal?.addEventListener("abort", abort);
	try {
		androidRequest(bridge, request);
		return await promise;
	} finally {
		bridge.removeEventListener("message", receive);
		signal?.removeEventListener("abort", abort);
	}
}

export async function incomingPath(bridge: AndroidBridge, id: number, cwd: string, signal: AbortSignal) {
	if (isRemoteLocation(cwd)) throw new Error("请切换到本机工作区后再打开手机文件。");
	return requestPath(bridge, { kind: "resolve", id, cwd }, signal);
}

// 每次只打开一个来源。按路径引用时不再把剩余正文传入 WebView。
export async function* incomingFiles(bridge: AndroidBridge, ids: number[], cwd: string, signal: AbortSignal) {
	for (const id of ids) {
		const response = await fetch(`/api/incoming/${id}`, { signal });
		const filename = response.headers.get("X-Name");
		if (!response.ok || !response.body || filename === null) throw new Error("无法读取分享的文件。");
		const name = decodeURIComponent(filename);
		const reader = response.body.getReader();
		const chunks: BlobPart[] = [];
		let size = 0;
		async function read(limit: number) {
			while (size < limit) {
				const { done, value } = await reader.read();
				if (done) break;
				chunks.push(value);
				size += value.length;
			}
			return new File(chunks, name);
		}
		try {
			const head = await read(FILE_HEADER_SIZE);
			yield {
				head,
				read: async () => head.size < FILE_HEADER_SIZE ? head : read(Infinity),
				async resolvePath() {
					// 提供方可能需要重新打开同一来源进行复制。
					await reader.cancel();
					return incomingPath(bridge, id, cwd, signal);
				},
			};
		} finally { await reader.cancel(); }
	}
}

export function androidColors(document: GuiConfigDocument): GuiConfigDocument {
	if (!window.opiAndroid || document.state !== "ready") return document;
	const accent = new URLSearchParams(location.search).get("accent");
	if (!accent) return document;
	const defaults = { ...document.defaults, theme_color: `#${accent}` };
	return document.content === null ? { ...document, defaults, value: defaults }
		: parseGuiConfig({ path: document.path, defaults }, document.content);
}

export function syncAndroidBars(bridge: AndroidBridge, theme: "system" | "dark" | "light") {
	const media = matchMedia("(prefers-color-scheme: dark)");
	const update = () => {
		const dark = theme === "dark" || theme === "system" && media.matches;
		androidRequest(bridge, { kind: "appearance", dark, background: GUI_BACKGROUNDS[dark ? "dark" : "light"] });
	};
	update();
	media.addEventListener("change", update);
	return () => media.removeEventListener("change", update);
}
