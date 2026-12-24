import { createServer, request as httpRequest } from "node:http";

export async function startProxyFixture(modelUrl: string) {
	const proxy = createServer((request, response) => {
		const target = new URL(request.url ?? "/", "http://proxy");
		if (target.hostname === "8.8.8.8") {
			response.writeHead(200, { "content-type": "text/plain" }).end("system-web " + "网页正文。".repeat(100));
			return;
		}
		const forwarded = httpRequest(new URL(target.pathname + target.search, modelUrl), {
			method: request.method, headers: request.headers, agent: false,
		}, (result) => { response.writeHead(result.statusCode ?? 500, result.headers); result.pipe(response); });
		request.pipe(forwarded);
		response.once("close", () => forwarded.destroy());
		forwarded.on("error", () => response.destroy());
	});
	const proxyPort = await listen(proxy);
	const explicit = createServer((_request, response) => {
		response.writeHead(200, { "content-type": "text/plain" }).end("explicit-web " + "工具代理正文。".repeat(100));
	});
	const explicitPort = await listen(explicit);
	return {
		url: `http://127.0.0.1:${proxyPort}`,
		explicitUrl: `http://127.0.0.1:${explicitPort}`,
		async close() {
			for (const server of [proxy, explicit]) server.closeAllConnections();
			await Promise.all([proxy, explicit].map(server => server[Symbol.asyncDispose]()));
		},
	};
}

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing test server address");
	return address.port;
}
