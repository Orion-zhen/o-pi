import { compileSearchTerms } from "../../harness/session/history/match-search-terms.ts";
import type { SessionSearchPage } from "../../protocol/session-search.ts";
import type { SessionSearch } from "./scan-sessions.ts";

interface Task {
	id: number;
	controller: AbortController;
	iterator: ReturnType<SessionSearch["search"]>;
	timer: ReturnType<typeof setTimeout> | undefined;
}

/** 每个客户端只保留当前搜索，旧请求不能操作替换后的任务。 */
export class SessionSearchTask {
	private task: Task | undefined;
	private latest = 0;

	constructor(private search: SessionSearch, private reportError: (error: unknown) => void) {}

	async start(id: number, cwd: string, text: string): Promise<SessionSearchPage> {
		// 不同 HTTP 请求可能乱序，迟到的启动不能替换新任务或重启已取消的搜索。
		if (id <= this.latest) throw new Error("搜索任务已结束，请重新搜索。");
		const match = compileSearchTerms(text);
		this.latest = id;
		const closing = this.release();
		const controller = new AbortController();
		const task = { id, controller, iterator: this.search.search(cwd, match, controller.signal), timer: undefined };
		this.task = task;
		await closing;
		controller.signal.throwIfAborted();
		return this.pull(task);
	}

	async next(id: number): Promise<SessionSearchPage> {
		const task = this.task;
		if (task?.id !== id) throw new Error("搜索任务已结束，请重新搜索。");
		if (!task.timer) throw new Error("上一批搜索结果尚未返回。");
		clearTimeout(task.timer);
		task.timer = undefined;
		return this.pull(task);
	}

	private async pull(task: Task): Promise<SessionSearchPage> {
		const result = await task.iterator.next().catch((error: unknown) => {
			if (this.task === task) this.task = undefined;
			throw error;
		});
		task.controller.signal.throwIfAborted();
		if (result.done) this.task = undefined;
		else {
			// HTTP 响应丢失或界面放弃拉取后，释放无人消费的扫描游标。
			task.timer = setTimeout(() => { void this.cancel(task.id).catch(this.reportError); }, 60_000);
			task.timer.unref();
		}
		return { ...result.value, done: !!result.done };
	}

	async cancel(id: number): Promise<void> {
		this.latest = Math.max(this.latest, id);
		if (this.task?.id === id) await this.release();
	}

	close() {
		this.latest = 0;
		return this.release();
	}

	private async release(): Promise<void> {
		const task = this.task;
		if (!task) return;
		this.task = undefined;
		clearTimeout(task.timer);
		task.controller.abort();
		await task.iterator[Symbol.asyncDispose]();
	}
}
