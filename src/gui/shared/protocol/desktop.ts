import { bool, obj, oneOf, type Static } from "@earendil-works/pi-schema";
import type { GuiConnection } from "./connection.ts";
import type { StorageGroup } from "../../../protocol/storage.ts";

export type DesktopCommand = "new" | "settings" | "resume";
export type DesktopDrop =
	| { kind: "cancel" }
	| { kind: "workspace"; path: string }
	| { kind: "insert"; attachments: number[]; references: string[] };
export const desktopAppearance = obj({ theme: oneOf(["system", "light", "dark"]), transparent: bool() });
export type DesktopAppearance = Static<typeof desktopAppearance>;
export interface DesktopAppearanceResult { transparencySupported: boolean; dark: boolean }
export interface DesktopBridge extends Pick<GuiConnection, "send" | "query"> {
	reportDiagnostic(value: import("../diagnostics/diagnostics.ts").GuiDiagnostic): Promise<import("../diagnostics/diagnostics.ts").DiagnosticReceipt | null>;
	readStorage(): Promise<StorageGroup>;
	clearStorage(ids: string[]): Promise<void>;
	setAppearance(value: DesktopAppearance): Promise<DesktopAppearanceResult>;
	subscribe(listener: (delivery: import("./sync.ts").GuiFrame) => void): () => void;
	acknowledge(id: number): void;
	onCommand(listener: (command: DesktopCommand) => void): () => void;
	copyMenu(text: string): void;
	fileMenu(cwd: string, path: string): Promise<void>;
	startDrag(cwd: string, path: string): Promise<void>;
	prepareDrop(cwd: string, files: File[]): Promise<DesktopDrop>;
	markRead(sessionId: string, completedAt: number): void;
	chooseDirectory(): Promise<string | null>;
	exportSession(sessionId: string, format: "jsonl" | "html"): Promise<string | null>;
	openExternal(url: string): Promise<void>;
	openFile(cwd: string, path: string): Promise<void>;
}
