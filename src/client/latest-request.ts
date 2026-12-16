type Result<T> = { state: "ready"; value: T } | { state: "error"; message: string };
export type Remote<T> = { state: "loading" } | Result<T>;

/** 取消只阻止旧结果发布，后台任务自行释放资源。 */
export class LatestRequest {
	private version = 0;
	cancel() { this.version++; }
	async run<T>(load: () => Promise<T>, receive: (result: Result<T>) => void) {
		const version = ++this.version;
		let result: Result<T>;
		try { result = { state: "ready", value: await load() }; }
		catch (error) { result = { state: "error", message: error instanceof Error ? error.message : String(error) }; }
		if (version === this.version) receive(result);
	}
}
