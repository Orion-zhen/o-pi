import type { ShellLimits } from "../shell-runtime/config.ts";
import { SHELL_STRUCTURED_BYTES, shellStructuredPreview } from "./structured-output.ts";
import { OutputCapture, limitCapturedPreview, type CaptureLocation } from "./output-capture.ts";
import { cleanForModel, createShellOutputView } from "./output-view.ts";
import { takeTailBytes } from "./utf8.ts";
import type { ShellExecutionResult, ShellRunStatus } from "./types.ts";

const UPDATE_THROTTLE_MS = 100;

/** 在命令所在机器落盘并生成预览，两种工作区共用输出预算与保留规则。 */
export async function runCapturedShell(
	limits: ShellLimits, timeout: number, location: CaptureLocation,
	run: (onData: (bytes: Buffer) => void | Promise<void>) => Promise<{ exitCode: number | null }>,
	onUpdate?: (text: string) => void,
): Promise<ShellExecutionResult> {
	const outputBudget = Math.max(limits.success_output_bytes, limits.failure_output_bytes);
	const modelPreviewBytes = Math.max(outputBudget * 4, limits.live_output_bytes * 2);
	const startedAt = Date.now();
	const capture = await OutputCapture.create({
		...location,
		maxCaptureBytes: limits.max_capture_bytes,
		previewBytes: Math.max(SHELL_STRUCTURED_BYTES, modelPreviewBytes),
	});

	let updateTimer: NodeJS.Timeout | undefined;
	let lastUpdateAt = 0;
	const clearUpdateTimer = () => {
		clearTimeout(updateTimer);
		updateTimer = undefined;
	};
	const emitUpdate = () => {
		lastUpdateAt = Date.now();
		const live = takeTailBytes(cleanForModel(capture.liveText(limits.live_output_bytes), "text").text, limits.live_output_bytes);
		onUpdate?.(`[running ${((lastUpdateAt - startedAt) / 1000).toFixed(1)}s]${live ? `\n\n${live}` : ""}`);
	};
	const scheduleUpdate = () => {
		if (onUpdate === undefined) return;
		const delay = UPDATE_THROTTLE_MS - (Date.now() - lastUpdateAt);
		if (delay <= 0) {
			clearUpdateTimer();
			emitUpdate();
		} else {
			updateTimer ??= setTimeout(() => {
				updateTimer = undefined;
				emitUpdate();
			}, delay);
		}
	};

	try {
		let status: ShellRunStatus = "exited";
		let exitCode: number | undefined;
		let shellExitAfterSeconds: number | undefined;
		try {
			const result = await run(data => {
				capture.append(data);
				scheduleUpdate();
				if ("temporary" in location) return capture.waitForLog();
			});
			exitCode = result.exitCode ?? undefined;
		} catch (error) {
			if (!(error instanceof Error)) throw error;
			if (error.message === "aborted") status = "aborted";
			else if (error.message === `timeout:${timeout}`) {
				status = "timed_out";
				// SDK 未导出超时错误类型，按本地后端契约读取可选诊断。
				const { shellExit } = error as Error & { shellExit?: { exitCode: number; afterSeconds: number } };
				exitCode = shellExit?.exitCode;
				shellExitAfterSeconds = shellExit?.afterSeconds;
			} else throw error;
		} finally {
			clearUpdateTimer();
		}
		const captured = await capture.finish();
		const script = shellStructuredPreview(captured.preview);
		const view = createShellOutputView({
			...captured,
			preview: limitCapturedPreview(captured.preview, modelPreviewBytes),
			status,
			...(exitCode !== undefined ? { exitCode } : {}),
			...(shellExitAfterSeconds !== undefined ? { shellExitAfterSeconds } : {}),
			durationMs: Date.now() - startedAt,
			limits,
		}, script.truncated);
		if (!view.keepLog) await capture.deleteLog();
		return {
			content: view.content,
			details: view.details,
			structuredContent: {
				...script, status, exit_code: exitCode ?? null, wall_time_seconds: view.details.duration_ms / 1000,
				...(shellExitAfterSeconds === undefined ? {} : { shell_exit_after_seconds: shellExitAfterSeconds }),
				capture_complete: captured.captureComplete,
				...(view.keepLog && captured.log),
			},
		};
	} catch (error) {
		await capture.discard().catch(() => undefined);
		throw error;
	}
}

