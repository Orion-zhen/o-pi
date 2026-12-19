import type { Server } from "node:http";
import { onTestFinished } from "vitest";

export async function listen(server: Server) {
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(() => {
		server.closeAllConnections();
		return server[Symbol.asyncDispose]();
	});
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("缺少测试服务地址");
	return `http://127.0.0.1:${address.port}`;
}
