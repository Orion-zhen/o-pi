export type AndroidBridge = Pick<MessagePort, "addEventListener" | "removeEventListener" | "postMessage">;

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

export type DirectoryRequest = { kind: "directory" };
export type FileRequest = { kind: "resolve"; id: number; cwd: string };
export type PathResult = { kind: "path"; id?: number } & ({ path: string | null } | { error: string });

export function androidRequest(bridge: AndroidBridge, request: AndroidRequest) {
	bridge.postMessage(JSON.stringify(request));
}
