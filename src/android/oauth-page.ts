import { OAUTH_PAGE_STYLE } from "@earendil-works/pi-ai/utils/oauth-page";
export { oauthErrorHtml } from "@earendil-works/pi-ai/utils/oauth-page";

// 授权码由 SDK 的本机回调接收，返回链接只唤起应用。
export function oauthSuccessHtml() {
	return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>opi 登录</title>
<style>${OAUTH_PAGE_STYLE}
  a { margin-top: 20px; padding: 12px 24px; border-radius: 12px; color: var(--bg); background: var(--text); text-decoration: none; }
</style>
<main><h1>已收到授权</h1><a href="dev.opi.android://oauth/return">返回 opi</a></main>
</html>`;
}
