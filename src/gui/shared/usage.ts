import type { UsageProviderError, UsageResetCredit } from "../../harness/models/usage/types.ts";

export function usageMeter(usedPercent: number | undefined) {
	const remaining = usedPercent === undefined ? undefined : 100 - usedPercent;
	const tone = remaining === undefined || remaining > 20 ? "success" : remaining > 5 ? "warning" : "danger";
	return { remaining, tone } as const;
}

export function usageErrorText(error: UsageProviderError): string {
	switch (error.code) {
		case "auth": return "认证失败，请检查凭据或重新登录。";
		case "timeout": return "查询超时，请稍后重试。";
		case "http": return `服务商返回 HTTP ${error.httpStatus}，请稍后重试。`;
		case "response_too_large": return "服务商响应过大，无法读取用量。";
		case "invalid_response": return "服务商返回了无法识别的用量数据。";
		case "request_failed": return "查询失败，请检查网络后重试。";
	}
}

export function canUseResetCredit(credit: UsageResetCredit, availableCount: number, generatedAt: string) {
	return availableCount > 0 && credit.id !== undefined && credit.status === "available"
		&& (credit.expiresAt === undefined || Date.parse(credit.expiresAt) > Date.parse(generatedAt));
}

export function expiryDistance(expiresAt: string | undefined, generatedAt: string): string {
	if (expiresAt === undefined) return "无到期时间";
	const ms = Date.parse(expiresAt) - Date.parse(generatedAt);
	if (ms <= 0) return "已到期";
	const minutes = Math.floor(ms / 60000);
	if (minutes === 0) return "不足 1 分钟";
	const hours = Math.floor(minutes / 60);
	const days = Math.floor(hours / 24);
	if (days > 0) return `${days} 天 ${hours % 24} 小时`;
	if (hours > 0) return `${hours} 小时 ${minutes % 60} 分钟`;
	return `${minutes} 分钟`;
}
