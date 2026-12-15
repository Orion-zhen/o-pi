/** 一个会话共享一条队列；等待中的调用可单独取消。 */
export class SubagentSession {
	private readonly lifetime = new AbortController();
	private readonly waiting = new Set<() => void>();
	private active = 0;
	private limit = 0;

	get closed() { return this.lifetime.signal.aborted; }

	close(): void {
		this.lifetime.abort(new DOMException("Subagent session shut down.", "AbortError"));
	}

	async run<T>(limit: number, external: AbortSignal | undefined, pause: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
		const signal = external ? AbortSignal.any([this.lifetime.signal, external]) : this.lifetime.signal;
		signal.throwIfAborted();
		if (pause.aborted) return;
		this.limit = limit;
		const waiting = AbortSignal.any([signal, pause]);
		const acquired = await new Promise<boolean>(resolve => {
			const start = () => { waiting.removeEventListener("abort", cancel); resolve(true); };
			const cancel = () => { this.waiting.delete(start); resolve(false); };
			waiting.addEventListener("abort", cancel, { once: true });
			this.waiting.add(start);
			this.drain();
		});
		try {
			signal.throwIfAborted();
			if (pause.aborted) return;
			return await work(signal);
		} finally {
			if (acquired) {
				this.active--;
				this.drain();
			}
		}
	}

	private drain(): void {
		for (const start of this.waiting) {
			if (this.active >= this.limit) break;
			this.waiting.delete(start);
			this.active++;
			start();
		}
	}
}
