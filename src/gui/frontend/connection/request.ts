export function interruptedRequest(kind: "action" | "query") {
	return new Error(kind === "query" ? "查询连接中断，请稍后重试。" : "连接中断。请求可能已执行，请检查会话后再决定是否重新提交。");
}
