import type { Page } from "@playwright/test";
import type { GuiDelivery } from "../../../src/gui/shared/protocol/sync.ts";
import type { SessionSnapshot } from "../../../src/harness/runtime/presentation/protocol/state.ts";

// 原生提供方的路由、标签和排序由宿主测试覆盖。浏览器只补齐 models.json 无法声明的展示字段。
export async function modelSnapshot(page: Page, update: (snapshot: Partial<SessionSnapshot>) => void) {
	await page.routeWebSocket(/\/api\/events/, socket => {
		const server = socket.connectToServer();
		server.onMessage(message => {
			const delivery: GuiDelivery = JSON.parse(String(message));
			if (delivery.kind === "frame") for (const event of delivery.events) {
				if ((event.type === "snapshot" || event.type === "patch") && event.value) update(event.value);
			}
			socket.send(JSON.stringify(delivery));
		});
	});
}
