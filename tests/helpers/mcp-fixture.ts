import { writeFile } from "node:fs/promises";
import path from "node:path";

export async function writeMcpFixture(directory: string, options: { delayMs?: number; shutdownLog?: string; resources?: boolean; resourceOnly?: boolean; scriptOnly?: boolean; reverseRefresh?: boolean; holdRefresh?: { entered: string; release: string } } = {}): Promise<string> {
	const file = path.join(directory, "mcp-fixture.mjs");
	await writeFile(file, `
		import { createInterface } from "node:readline";
		import { existsSync, writeFileSync } from "node:fs";
		const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
		const log = ${JSON.stringify(options.shutdownLog ?? null)};
		if (log) writeFileSync(log, "started");
		let generation = 0, stale, refresh;
		const reverse = ${!!options.reverseRefresh};
		for await (const line of createInterface({ input: process.stdin })) {
			const request = JSON.parse(line);
			if (!("id" in request)) continue;
			let result;
			switch (request.method) {
				case "initialize": result = { protocolVersion: request.params.protocolVersion, capabilities: ${JSON.stringify({ ...options.resourceOnly ? {} : { tools: { listChanged: true } }, ...options.resources || options.resourceOnly ? { resources: {} } : {} })}, serverInfo: { name: "fixture", version: "1" }, instructions: "MCP_VISIBILITY_NAMESPACE" }; break;
				case "ping": result = {}; break;
				case "tools/list":
					generation++;
					if (reverse && generation === 2) { stale = request.id; continue; }
					if (reverse && generation === 3) {
						send({ id: request.id, result: { tools: [] } });
						send({ id: stale, result: { tools: [{ name: "probe", inputSchema: { type: "object" } }] } });
						send({ id: refresh, result: { content: [{ type: "text", text: "refreshed" }] } });
						continue;
					}
					result = { tools: (generation > 1 ? ["probe", "refresh", "extra"] : ["probe", "refresh"]).map(name => ({ name, description: "MCP_VISIBILITY_" + name + " " + generation, inputSchema: { type: "object", properties: ${JSON.stringify(options.scriptOnly ? { $vectorSearch: { type: "string" } } : {})} } })) }; break;
				case "tools/call":
					if (${options.delayMs ?? 0}) await new Promise(resolve => setTimeout(resolve, ${options.delayMs ?? 0}));
					if (request.params.name === "refresh") {
						const gate = ${JSON.stringify(options.holdRefresh ?? null)};
						if (gate) { writeFileSync(gate.entered, "started"); while (!existsSync(gate.release)) await new Promise(r => setTimeout(r, 10)); }
						send({ method: "notifications/tools/list_changed" });
						if (reverse) { refresh = request.id; send({ method: "notifications/tools/list_changed" }); continue; }
					}
					result = { content: [{ type: "text", text: "MCP_RESULT_" + request.params.name }] }; break;
				case "resources/list": result = { resources: [{ uri: "fixture://document", name: "Fixture document" }] }; break;
				case "resources/templates/list": result = { resourceTemplates: [{ uriTemplate: "fixture://{name}", name: "Fixture template" }] }; break;
				case "resources/read": result = { contents: [{ uri: request.params.uri, text: "RESOURCE_RESULT" }] }; break;
				default: throw new Error(request.method);
			}
			send({ id: request.id, result });
		}
		if (log) writeFileSync(log, "released");
	`);
	return file;
}

export async function writeMcpChoices(agentDir: string) {
	const script = await writeMcpFixture(agentDir);
	const server = { command: process.execPath, args: [script], exposure: "direct" };
	await writeFile(path.join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { first: server, second: server } }));
}
