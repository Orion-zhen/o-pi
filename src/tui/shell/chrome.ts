import path from "node:path";
import type { Theme, WorkingIndicatorOptions } from "../render.ts";
import { tuiIcon } from "../components/icons.ts";
import { joinParts } from "../components/text.ts";
import type { TuiConfig, TuiRunStatus, TuiWorkspace } from "../types.ts";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function workingIndicatorOptions(config: TuiConfig, theme: Pick<Theme, "fg">): WorkingIndicatorOptions {
	switch (config.chrome.working_indicator) {
		case "off": return { frames: [] };
		case "dot": return { frames: [theme.fg("warning", tuiIcon("running"))] };
		case "spinner": return { frames: SPINNER_FRAMES.map((frame) => theme.fg("warning", frame)), intervalMs: 80 };
	}
}

export function formatTitle({ cwd, remoteHost, git }: TuiWorkspace, status: TuiRunStatus, sessionName?: string, modelId?: string): string {
	return joinParts(["π opi", sessionName, remoteHost ? `${remoteHost}:${cwd}` : path.basename(cwd), git, modelId, status], " · ");
}
