import type { Theme } from "@earendil-works/pi-coding-agent";

import { BorderedScrollViewer } from "../../components/scroll-viewer.ts";
import type { LiveTelemetryReport } from "../../../harness/telemetry/report/types.ts";
import { renderLiveTelemetry } from "./render-live.ts";

const VIEWER_BODY_ROWS_RATIO = 0.8;
const SECTION_HEADINGS = new Set([
	"Session Info",
	"Tool Calls",
	"Edits & Batches",
	"Candidate Ranking (Heuristic)",
	"Candidate Source Families",
	"Candidate Sources",
]);

/** /telemetry read-only current-session report. */
export class TelemetryViewer extends BorderedScrollViewer {
	private readonly headingTheme: Pick<Theme, "fg">;

	constructor(
		private readonly report: LiveTelemetryReport,
		theme: Pick<Theme, "fg">,
		getRows: () => number,
		done: () => void,
	) {
		super(theme, getRows, done, VIEWER_BODY_ROWS_RATIO, true);
		this.headingTheme = theme;
	}

	protected renderLines(width: number): string[] {
		return renderLiveTelemetry(this.report, width).map((line) => SECTION_HEADINGS.has(line) ? this.headingTheme.fg("mdHeading", line) : line);
	}
}
