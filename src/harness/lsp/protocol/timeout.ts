export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	const timeout = Promise.withResolvers<never>();
	const timer = setTimeout(() => timeout.reject(new Error("timeout")), timeoutMs);
	try {
		return await Promise.race([promise, timeout.promise]);
	} finally {
		clearTimeout(timer);
	}
}

/** 关闭连接时，成功和失败都算已结束，只有超过期限才返回 false。 */
export async function settleUntil(promise: Promise<unknown>, deadline: number): Promise<boolean> {
	const settled = Promise.allSettled([promise]);
	const remainingMs = deadline - Date.now();
	if (remainingMs <= 0) return false;
	return withTimeout(settled, remainingMs).then(() => true, () => false);
}
