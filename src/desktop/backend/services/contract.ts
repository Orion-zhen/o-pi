export type ServiceRequest =
	| { kind: "spawn"; cwd: string; env: NodeJS.ProcessEnv }
	| { kind: "proxy"; url: string }
	| { kind: "websocket"; url: string; options: SocketOptions };

export type ServiceCall = { id: number; request: ServiceRequest };

export type ServiceReply =
	| { id: number; kind: "port" }
	| { id: number; kind: "proxy"; value: string }
	| { id: number; kind: "error"; message: string };

export type ProcessEvent =
	| { kind: "stdout" | "stderr"; data: Uint8Array }
	| { kind: "exit"; code: number };

export type SocketOptions = { headers: Record<string, string> };

export type SocketCommand =
	| { kind: "send"; data: string }
	| { kind: "close"; code: number; reason: string };

export type SocketEvent =
	| { kind: "open" }
	| { kind: "message"; data: string | ArrayBuffer }
	| { kind: "error"; message: string }
	| { kind: "close"; code: number; reason: string; wasClean: boolean };
