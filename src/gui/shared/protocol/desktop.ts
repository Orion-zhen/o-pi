import type { GuiConnection } from "./connection.ts";
import type { StorageGroup } from "../storage.ts";

export type DesktopCommand = "new" | "settings" | "resume";
export type DesktopDrop =
	| { kind: "cancel" }
	| { kind: "workspace"; path: string }
	| { kind: "insert"; attachments: number[]; references: string[] };
export interface DesktopAppearance { theme: "system" | "light" | "dark"; transparent: boolean }
export interface DesktopBridge extends Pick<GuiConnection, "send" | "query"> {
	reportDiagnostic(value: import("../diagnostics/diagnostics.ts").GuiDiagnostic): Promise<import("../diagnostics/diagnostics.ts").DiagnosticReceipt | null>;
	readStorage(): Promise<StorageGroup>;
	clearStorage(ids: string[]): Promise<void>;
	/** 返回平台是否支持桌面透明，不受当前开关或辅助功能设置影响。 */
	setAppearance(value: DesktopAppearance): Promise<boolean>;
	subscribe(listener: (delivery: import("./sync.ts").GuiFrame) => void): () => void;
	acknowledge(id: number): void;
	onCommand(listener: (command: DesktopCommand) => void): () => void;
	fileMenu(cwd: string, path: string): Promise<void>;
	startDrag(cwd: string, path: string): Promise<void>;
	prepareDrop(cwd: string, files: File[]): Promise<DesktopDrop>;
	markRead(sessionId: string, completedAt: number): void;
	chooseDirectory(): Promise<string | null>;
	openExternal(url: string): Promise<void>;
	openFile(cwd: string, path: string): Promise<void>;
}
