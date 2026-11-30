import { executeShell, type ShellCommand } from "./execute.ts";
import { shellStructuredPreview } from "./output/structured.ts";
import { OutputCapture, type CaptureLocation } from "./output/capture.ts";
import { cleanForModel, formatHeader, renderModelPreview } from "./output/view.ts";
import { takeTailBytes } from "./output/utf8.ts";
import type { ShellExecutionResult, ShellToolDetails } from "./types.ts";

const UPDATE_THROTTLE_MS = 100;

/** 在命令所在机器落盘并生成预览，两种工作区共用输出预算与保留规则。 */
export async function runCapturedShell(command: ShellCommand, location: CaptureLocation, signal?: AbortSignal, onUpdate?: (text: string) => void): Promise<ShellExecutionResult> {
	const { limits } = command;
	const startedAt = Date.now();
	const capture = await OutputCapture.create(location, limits);

	let updateTimer: NodeJS.Timeout | undefined;
	let lastUpdateAt = 0;
	const emitUpdate = () => {
		updateTimer = undefined;
		lastUpdateAt = Date.now();
		const live = takeTailBytes(cleanForModel(capture.liveText(), "text").text, limits.live_output_bytes);
		onUpdate?.(`[running ${((lastUpdateAt - startedAt) / 1000).toFixed(1)}s]${live ? `\n\n${live}` : ""}`);
	};
	const onData = (bytes: Buffer) => {
		capture.append(bytes);
		if (!onUpdate) return;
		const delay = UPDATE_THROTTLE_MS - (Date.now() - lastUpdateAt);
		if (delay <= 0) {
			clearTimeout(updateTimer);
			emitUpdate();
		} else {
			updateTimer ??= setTimeout(emitUpdate, delay);
		}
	};

	try {
		const outcome = await executeShell(command, onData, signal).finally(() => clearTimeout(updateTimer));
		const captured = await capture.finish();
		const script = shellStructuredPreview(captured.scriptPreview);
		const duration = Date.now() - startedAt;
		const failed = outcome.status !== "exited" || outcome.exit_code !== 0;
		const budget = failed ? limits.failure_output_bytes : limits.success_output_bytes;
		const { body, state, ...metrics } = renderModelPreview(captured.modelPreview, captured.binary, budget, failed);
		const outputState = !captured.captureComplete && "full_output_path" in captured.log ? "capture_truncated" : state;
		const keepLog = outputState !== "complete" || failed || script.truncated;
		if (!keepLog) await capture.deleteLog();

		const { exit_code, ...status } = outcome;
		const shared = { ...status, capture_complete: captured.captureComplete, ...(keepLog ? captured.log : {}) };
		const details: ShellToolDetails = {
			...shared, ...(exit_code !== null && { exit_code }), duration_ms: duration,
			output_state: outputState, ...metrics, total_bytes: captured.totalBytes, total_lines: captured.totalLines,
		};
		const header = formatHeader(details);
		return {
			content: body ? `${header}\n${body}` : header, details,
			structuredContent: { ...shared, exit_code, wall_time_seconds: duration / 1000, ...script },
		};
	} catch (error) {
		await capture.discard().catch(() => undefined);
		throw error;
	}
}
