import { afterEach, describe, expect, it, vi } from "vitest";
import { OAuthBrowser } from "../../../../../src/gui/frontend/features/auth/oauth-browser.ts";

const popup = () => ({
	opener: {}, closed: false,
	document: { title: "", body: { textContent: "" } },
	location: { replace: vi.fn() }, close: vi.fn(),
});
afterEach(() => vi.unstubAllGlobals());

describe("OAuth 浏览器导航", () => {
	it("选择登录方式时关闭空白窗口，选择后用新窗口导航并保留授权页面", async () => {
		const first = popup(), second = popup();
		vi.stubGlobal("window", { open: vi.fn(() => second).mockReturnValueOnce(first) });
		const oauth = new OAuthBrowser();
		oauth.prepare();
		oauth.waitForInput();
		expect(first.close).toHaveBeenCalledOnce();
		oauth.resume();
		await oauth.open("https://example.com/oauth");
		expect(second.opener).toBeNull();
		expect(second.location.replace).toHaveBeenCalledWith("https://example.com/oauth");
		oauth.finish();
		expect(second.close).not.toHaveBeenCalled();
	});

	it("取消时关闭尚未导航的窗口，迟到事件不打开浏览器", async () => {
		const pending = popup();
		vi.stubGlobal("window", { open: () => pending });
		const oauth = new OAuthBrowser();
		oauth.prepare();
		oauth.finish();
		await oauth.open("https://example.com/oauth");
		expect(pending.close).toHaveBeenCalledOnce();
		expect(pending.location.replace).not.toHaveBeenCalled();
	});

	it("Android 选择登录方式前后都不预开窗口，收到认证链接后交给系统", async () => {
		const open = vi.fn(), postMessage = vi.fn();
		vi.stubGlobal("window", { open, opiAndroid: { postMessage } });
		const oauth = new OAuthBrowser();
		oauth.prepare();
		oauth.waitForInput();
		oauth.resume();
		const url = "https://example.com/oauth";
		await oauth.open(url);
		expect(open).not.toHaveBeenCalled();
		expect(postMessage).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ kind: "external", url }));
	});

	it("Desktop 对重复链接只打开一次系统浏览器，拒绝无效协议", async () => {
		const openExternal = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal("window", { opi: { openExternal } });
		const oauth = new OAuthBrowser();
		oauth.prepare();
		await oauth.open("https://example.com/oauth");
		await oauth.open("https://example.com/oauth");
		await expect(oauth.open("javascript:alert(1)")).rejects.toThrow("无效认证链接");
		expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://example.com/oauth");
	});
});
