/** 脚本动态提交调用。串行调用等待所有前序调用，后续调用再等待它结束。 */
export class ToolScheduler {
	private barrier = Promise.resolve();
	private readonly parallel = new Set<Promise<void>>();

	async settle(): Promise<void> {
		await Promise.all([this.barrier, ...this.parallel]);
	}

	async run<T>(sequential: boolean, execute: () => Promise<T>): Promise<T> {
		const ready = sequential ? this.settle() : this.barrier;
		const { promise, resolve } = Promise.withResolvers<void>();
		if (sequential) {
			this.parallel.clear();
			this.barrier = promise;
		} else this.parallel.add(promise);
		try {
			await ready;
			return await execute();
		} finally {
			this.parallel.delete(promise);
			resolve();
		}
	}
}
