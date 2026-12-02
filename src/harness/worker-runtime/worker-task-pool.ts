import type { Worker } from "node:worker_threads";
import { createTypeScriptWorker } from "./typescript-worker.ts";

export class WorkerTaskAbortedError extends Error {
	constructor() {
		super("worker task aborted");
		this.name = "WorkerTaskAbortedError";
	}
}

export type WorkerTaskResponse<TResult> = { readonly result: TResult } | { readonly error: string };

interface Task<TRequest, TResult> {
	request: TRequest;
	signal: AbortSignal;
	abort(): void;
	resolve(value: TResult): void;
	reject(error: unknown): void;
}

export class WorkerTaskPool<TRequest, TResult> {
	private readonly queue = new Set<Task<TRequest, TResult>>();
	// 每个线程同时只执行一个任务。空闲时保留在表中，终止前移除。
	private readonly workers = new Map<Worker, Task<TRequest, TResult> | undefined>();

	constructor(private readonly entry: URL, private readonly limit: number) {}

	run(request: TRequest, signal: AbortSignal): Promise<TResult> {
		if (signal.aborted) return Promise.reject(new WorkerTaskAbortedError());
		return new Promise((resolve, reject) => {
			const onAbort = () => task.abort();
			const task: Task<TRequest, TResult> = {
				request, signal,
				abort: () => {
					this.queue.delete(task);
					task.reject(new WorkerTaskAbortedError());
				},
				resolve: value => { signal.removeEventListener("abort", onAbort); resolve(value); },
				reject: error => { signal.removeEventListener("abort", onAbort); reject(error); },
			};
			signal.addEventListener("abort", onAbort);
			this.queue.add(task);
			this.dispatch();
		});
	}

	dispose(): void {
		for (const task of this.queue) task.abort();
		for (const worker of this.workers.keys()) this.retire(worker, new WorkerTaskAbortedError());
	}

	private dispatch(): void {
		for (const task of this.queue) {
			// 同一信号的其他取消监听器可能还未执行。
			if (task.signal.aborted) {
				task.abort();
				continue;
			}
			const idle = this.workers.entries().find(([, active]) => active === undefined)?.[0];
			if (!idle && this.workers.size >= this.limit) return;
			this.queue.delete(task);
			let worker: Worker;
			try {
				worker = idle ?? this.spawnWorker();
			} catch (error) {
				task.reject(error);
				continue;
			}
			this.workers.set(worker, task);
			task.abort = () => this.failWorker(worker, new WorkerTaskAbortedError());
			worker.ref();
			try {
				worker.postMessage(task.request);
			} catch (error) {
				this.retire(worker, error);
			}
		}
	}

	private spawnWorker(): Worker {
		const worker = createTypeScriptWorker(this.entry);
		worker.on("message", (response: WorkerTaskResponse<TResult>) => {
			const task = this.workers.get(worker);
			if (!task) return;
			this.workers.set(worker, undefined);
			worker.unref();
			if ("error" in response) task.reject(new Error(response.error));
			else task.resolve(response.result);
			this.dispatch();
		});
		worker.on("error", (error: Error) => this.failWorker(worker, error));
		worker.on("exit", (code: number) => {
			const task = this.workers.get(worker);
			if (!this.workers.delete(worker)) return;
			task?.reject(new Error(`${this.entry.pathname} exited with code ${code}`));
			this.dispatch();
		});
		return worker;
	}

	private failWorker(worker: Worker, error: Error): void {
		if (!this.workers.has(worker)) return;
		this.retire(worker, error);
		this.dispatch();
	}

	private retire(worker: Worker, error: unknown): void {
		const task = this.workers.get(worker);
		this.workers.delete(worker);
		task?.reject(error);
		void worker.terminate();
	}
}
