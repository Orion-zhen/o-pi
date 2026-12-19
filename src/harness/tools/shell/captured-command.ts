import { executeShell } from "./execute.ts";
import type { ShellCommand } from "./runtime/spawn.ts";
import { shellStructuredPreview } from "./output/structured.ts";
import { OutputWindow } from "./output/capture.ts";
import { createCaptureLog, type CaptureLocation } from "./output/log.ts";
import type { ShellLimits } from "./runtime/config.ts";
import { cleanForModel, formatHeader, renderModelPreview } from "./output/view.ts";
import { takeTailBytes } from "./output/utf8.ts";
import type { ShellExecutionResult, ShellToolDetails } from "./types.ts";

const UPDATE_THROTTLE_MS = 100;

/** 在命令所在机器落盘并生成预览，两种工作区共用输出预算与保留规则。 */
export async function runCapturedShell(command: ShellCommand & { timeout: number; limits: ShellLimits }, location: CaptureLocation, signal?: AbortSignal, onUpdate?: (text: string) => void): Promise<ShellExecutionResult> {
	const { limits } = command;
	const startedAt = Date.now();
	const window = new OutputWindow(limits);
	const log = await createCaptureLog(location, limits.max_capture_bytes);

	let updateTimer: NodeJS.Timeout | undefined;
	let lastUpdateAt = 0;
	const emitUpdate = () => {
		updateTimer = undefined;
		lastUpdateAt = Date.now();
		const live = takeTailBytes(cleanForModel(window.liveText(), "text").text, limits.live_output_bytes);
		onUpdate?.(`[running ${((lastUpdateAt - startedAt) / 1000).toFixed(1)}s]${live ? `\n\n${live}` : ""}`);
	};
	const onData = (bytes: Buffer) => {
		window.append(bytes);
		log.append(bytes);
		if (!onUpdate) return;
		const delay = UPDATE_THROTTLE_MS - (Date.now() - lastUpdateAt);
		if (delay <= 0) {
			clearTimeout(updateTimer);
			emitUpdate();
		} else {
			updateTimer ??= setTimeout(emitUpdate, delay);
		}
	};

	let result: ShellExecutionResult;
	try {
		const outcome = await executeShell(command, onData, signal).finally(() => clearTimeout(updateTimer));
		const file = await log.finish();
		const captured = window.result();
		const script = shellStructuredPreview(captured.scriptPreview);
		const duration = Date.now() - startedAt;
		const failed = outcome.status !== "exited" || outcome.exit_code !== 0;
		const budget = failed ? limits.failure_output_bytes : limits.success_output_bytes;
		const { body, state, ...metrics } = renderModelPreview(captured.modelPreview, captured.binary, budget, failed);
		const outputState = file.kind === "limited" ? "capture_truncated" : state;
		const keepLog = outputState !== "complete" || failed || script.truncated;

		const { exit_code, ...status } = outcome;
		const retained = !keepLog ? {} : file.kind === "unavailable" ? { full_output_error: file.error } : { full_output_path: file.path };
		const shared = { ...status, capture_complete: file.kind === "complete", ...retained };
		const details: ShellToolDetails = {
			...shared, ...(exit_code !== null && { exit_code }), duration_ms: duration,
			output_state: outputState, ...metrics, total_bytes: captured.totalBytes, total_lines: captured.totalLines,
		};
		const header = formatHeader(outcome, details);
		result = {
			content: body ? `${header}\n${body}` : header, details,
			structuredContent: { ...shared, exit_code, wall_time_seconds: duration / 1000, ...script },
		};
		if (keepLog) return result;
	} catch (error) {
		await log.discard().catch(() => undefined);
		throw error;
	}
	await log.discard();
	return result;
}
