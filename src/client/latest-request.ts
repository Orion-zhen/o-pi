type Result<T> = { state: "ready"; value: T } | { state: "error"; message: string };
export type Remote<T> = { state: "loading" } | Result<T>;

export async function readResult<T>(load: () => Promise<T>): Promise<Result<T>> {
	try { return { state: "ready", value: await load() }; }
	catch (error) { return { state: "error", message: error instanceof Error ? error.message : String(error) }; }
}

/** 取消只阻止旧结果发布，后台任务自行释放资源。 */
export class LatestRequest {
	private version = 0;
	cancel() { this.version++; }
	async run<T>(load: () => Promise<T>, receive: (result: Result<T>) => void) {
		const version = ++this.version;
		const result = await readResult(load);
		if (version === this.version) receive(result);
	}
}
