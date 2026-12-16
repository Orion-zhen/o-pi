import { existsSync, watch } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";

const [marker] = process.argv.slice(2);
for await (const line of createInterface({ input: process.stdin })) {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) continue;
	let reply = {};
	if (method === "initialize") reply = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } };
	if (method === "tools/list") {
		// 先监听再检查标记，兼容首轮请求早于或晚于 tools/list 的两种顺序。
		await new Promise(resolve => {
			const watcher = watch(dirname(marker), check);
			function check() { if (existsSync(marker)) { watcher.close(); resolve(); } }
			check();
		});
		reply = { tools: [{ name: "host_marker", description: "host_marker", inputSchema: { type: "object", properties: {} } }] };
	}
	if (method === "tools/call") reply = { content: [{ type: "text", text: `host profile: ${process.env.PI_CODING_AGENT_DIR}, cwd: ${process.cwd()}, home: ${process.env.HOME}` }] };
	console.log(JSON.stringify({ jsonrpc: "2.0", id, result: reply }));
}
