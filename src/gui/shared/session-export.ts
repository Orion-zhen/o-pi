import type { Tool } from "@earendil-works/pi-ai";
import type { SessionEntry, SessionHeader } from "../../harness/session/history/types.ts";
import type { GuiAppearance } from "../../harness/runtime/presentation/config/preferences.ts";

export interface SessionExport {
	name: string;
	header: SessionHeader;
	entries: SessionEntry[];
	leafId: string | null;
	systemPrompt: string;
	tools: Pick<Tool, "name" | "description" | "parameters">[];
	appearance: GuiAppearance;
}
