import { prepareExternal, type ExternalNavigation } from "@/ui/platform/external.ts";

export class OAuthBrowser {
	private navigation: ExternalNavigation | undefined;
	private readonly opened = new Set<string>();

	prepare(): void {
		this.finish();
		this.navigation = prepareExternal("正在准备 OAuth 登录", "正在准备认证页面，请在 opi 中完成登录方式选择。");
	}

	waitForInput(): void {
		this.navigation?.cancel?.();
	}

	resume(): void {
		if (this.navigation && this.opened.size === 0) this.prepare();
	}

	async open(url: string): Promise<void> {
		if (!this.navigation || this.opened.has(url)) return;
		if (!["https:", "http:"].includes(new URL(url).protocol)) throw new Error("无效认证链接。");
		this.opened.add(url);
		await this.navigation.open(url);
	}

	finish(): void {
		this.waitForInput();
		this.navigation = undefined;
		this.opened.clear();
	}
}
