import type { SessionManager as SdkSessionManager } from "@earendil-works/pi-coding-agent";

// 旧运行时以含私有字段的类声明参数，实际只调用公开方法。原生存储不创建第二个写入者。
export function sdkManager(manager: Pick<SdkSessionManager, keyof SdkSessionManager>): SdkSessionManager {
	return manager as SdkSessionManager;
}
