import type { CodeAnalysisStatus } from "../../code-index/types.ts";
import { createOperationDeadline, waitUnlessAborted, type OperationDeadline } from "./deadline.ts";

/** 成功事实独立保留，覆盖状态按固定优先级聚合。 */
export function combinedStatus(statuses: readonly CodeAnalysisStatus[]): CodeAnalysisStatus {
	for (const status of ["timeout", "unavailable", "skipped", "unsupported"] as const) {
		if (statuses.includes(status)) return status;
	}
	return "ok";
}

/** 一次分析只计时一次，启动、排队、加载和协议请求共用剩余预算。 */
export class AnalysisRequests {
	private readonly operation: OperationDeadline;

	constructor(signal: AbortSignal, timeoutMs: number) {
		this.operation = createOperationDeadline(signal, timeoutMs);
	}

	get signal(): AbortSignal { return this.operation.signal; }

	async run<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
		const { signal } = this;
		if (signal.aborted) return undefined;
		return waitUnlessAborted(request(signal), signal);
	}

	dispose(): void {
		this.operation.dispose();
	}
}
