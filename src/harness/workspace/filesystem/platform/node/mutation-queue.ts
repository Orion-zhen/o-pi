/** 同一规范路径的写操作按入队顺序执行。等待者随租约取消。 */
export class MutationQueue {
	private readonly entries = new Map<string, Set<() => void>>();

	constructor(private readonly platform: NodeJS.Platform) {}

	async run<T>(key: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
		signal.throwIfAborted();
		const queueKey = this.platform === "win32" ? key.toLocaleLowerCase() : key;
		let waiters = this.entries.get(queueKey);
		if (waiters === undefined) {
			waiters = new Set();
			this.entries.set(queueKey, waiters);
		} else {
			await waitForTurn(waiters, signal);
		}
		try {
			signal.throwIfAborted();
			return await operation();
		} finally {
			const next = waiters.values().next();
			if (next.done) this.entries.delete(queueKey);
			else next.value();
		}
	}
}

function waitForTurn(waiters: Set<() => void>, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		function grant() {
			waiters.delete(grant);
			signal.removeEventListener("abort", cancel);
			resolve();
		}
		function cancel() {
			waiters.delete(grant);
			reject(signal.reason);
		}
		waiters.add(grant);
		signal.addEventListener("abort", cancel, { once: true });
	});
}
