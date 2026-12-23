import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

async function run({ kind, text }) {
	const file = "验证.txt";
	const agent = join(process.env.PI_CODING_AGENT_DIR, file);
	if (kind === "read") return { text: await readFile(file, "utf8"), agent: await readFile(agent, "utf8") };
	await writeFile(file, text);
	await writeFile(agent, "配置");
	await writeFile(join(tmpdir(), file), "临时");
	const worker = new Worker(`
		const { parentPort, workerData } = require("node:worker_threads");
		parentPort.postMessage(workerData + 1);
	`, { eval: true, workerData: 41 });
	const [answer] = await once(worker, "message");
	const { instance } = await WebAssembly.instantiate(Uint8Array.of(
		0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0,
		7, 10, 1, 6, 97, 110, 115, 119, 101, 114, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11,
	));
	return {
		text, worker: answer, wasm: instance.exports.answer(), arch: process.arch, node: process.version,
		pid: process.pid, home: homedir(), cwd: process.cwd(), tmp: tmpdir(),
		resource: await readFile(join(process.env.PI_OPI_RESOURCE_DIR, "probe.txt"), "utf8"),
	};
}

export function startEngine(cwd, post) {
	return {
		receive(json) {
			const request = JSON.parse(json);
			if (request.kind === "unsubscribe") return;
			run(request).then(result => post(JSON.stringify(result)), error => post(JSON.stringify({ error: error.stack })));
		},
		dispose() {},
	};
}
