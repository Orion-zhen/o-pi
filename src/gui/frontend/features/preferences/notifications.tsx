import { useEffect, useState } from "react";
import { browserNotificationPermission, NOTIFICATION_PERMISSION_CHANGED, requestNotificationPermission } from "@/connection/notifications.ts";
import { Button } from "@/ui/controls/button.tsx";
import { androidRequest } from "../../../shared/protocol/android.ts";
import { Feedback } from "@/ui/feedback/feedback.tsx";
import { SettingsSection } from "@/forms/settings-controls.tsx";

export function NotificationSettings() {
	const bridge = window.opiAndroid;
	if (bridge) return <SettingsSection title="通知权限">
		<Button onClick={() => androidRequest(bridge, { kind: "notifications" })}>系统通知设置</Button>
	</SettingsSection>;
	return <BrowserNotifications />;
}

function BrowserNotifications() {
	const [permission, setPermission] = useState(browserNotificationPermission);
	const [error, setError] = useState("");
	useEffect(() => {
		const update = () => setPermission(browserNotificationPermission());
		window.addEventListener("focus", update);
		window.addEventListener(NOTIFICATION_PERMISSION_CHANGED, update);
		return () => { window.removeEventListener("focus", update); window.removeEventListener(NOTIFICATION_PERMISSION_CHANGED, update); };
	}, []);
	return <SettingsSection title="通知权限">
		{permission === "default" ? <Button onClick={() => { void requestNotificationPermission().catch((error: unknown) => setError(String(error))); }}>允许浏览器通知</Button>
			: <p>{permission === "granted" ? "已允许通知" : permission === "denied" ? "通知已被拒绝，请在浏览器网站设置中修改。" : "当前浏览器不支持通知，或页面不是安全上下文。"}</p>}
		<Feedback compact message={error} tone="error" />
	</SettingsSection>;
}
