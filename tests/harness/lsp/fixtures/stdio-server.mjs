import { writeFileSync } from "node:fs";
import { StreamMessageReader } from "vscode-jsonrpc/node";

const [, , mode, metadataPath] = process.argv;

if (mode === "stubborn") {
	writeFileSync(metadataPath, String(process.pid));
	process.on("SIGTERM", () => undefined);
	setInterval(() => undefined, 1000);
}

const reader = new StreamMessageReader(process.stdin);
reader.onError(() => process.exit(2));
reader.listen(handle);

function handle(message) {
	if (message.method === "initialize") {
		if (mode === "ssh") writeFileSync(metadataPath, JSON.stringify({ root: process.cwd(), home: process.env.HOME, parent: message.params.processId }));
		const respond = () => send({ id: message.id, result: { capabilities: {
			workspaceSymbolProvider: true,
			...(mode === "ssh" ? { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } } : {}),
		} } });
		if (mode === "stderr-crash") {
			process.stderr.write(`${"x".repeat(1024 * 1024)}\nSTDERR_TAIL_MARKER\n`, respond);
		} else {
			respond();
		}
		return;
	}
	if (mode === "ssh" && message.method === "textDocument/diagnostic") {
		send({ id: message.id, result: { kind: "full", items: [{ message: "remote diagnostic", severity: 1,
			range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] } });
		return;
	}
	if (message.method === "workspace/symbol") {
		if (mode === "stderr-crash") process.exit(3);
		send({ id: message.id, result: [] });
		return;
	}
	if (message.method === "shutdown") {
		send({ id: message.id, result: null });
		return;
	}
	if (message.method === "exit" && mode !== "stubborn") process.exit(0);
}

function send(message) {
	const body = JSON.stringify({ jsonrpc: "2.0", ...message });
	process.stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
}
