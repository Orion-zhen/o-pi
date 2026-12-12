import { useCallback, useLayoutEffect, useRef, useState } from "react";

export type OperationState<Args extends unknown[], T> =
	| { state: "idle" }
	| { state: "pending"; args: Args }
	| { state: "succeeded"; args: Args; value: T }
	| { state: "failed"; args: Args; message: string };

/** 一次操作只有一个状态所有者。卸载只使界面回调失效，不取消已经提交的任务。 */
export function useOperation<Args extends unknown[], T>(task: (...args: Args) => Promise<T>, succeeded?: (value: T, ...args: Args) => void) {
	const [state, setState] = useState<OperationState<Args, T>>({ state: "idle" });
	const current = useRef<Args | null>(null);
	useLayoutEffect(() => () => { current.current = null; }, []);
	const run = useCallback(async (...args: Args) => {
		if (current.current) return;
		current.current = args;
		setState({ state: "pending", args });
		let result: OperationState<Args, T>;
		try { result = { state: "succeeded", args, value: await task(...args) }; }
		catch (error) { result = { state: "failed", args, message: error instanceof Error ? error.message : String(error) }; }
		if (current.current !== args) return;
		current.current = null;
		setState(result);
		// 成功回调中的程序错误交给全局诊断，不伪装成请求失败。
		if (result.state === "succeeded") succeeded?.(result.value, ...args);
	}, [task, succeeded]);
	const reset = useCallback((discard?: () => void) => {
		if (current.current) return;
		discard?.();
		setState({ state: "idle" });
	}, []);
	return { state, run, reset, pending: state.state === "pending", error: state.state === "failed" ? state.message : "" };
}
