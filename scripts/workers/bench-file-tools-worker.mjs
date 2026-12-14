import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { loadTypeScript, fromRoot } from "../benchmark/loader.mjs";

if (process.argv[2] === "search") {
	await runSearchBenchmark();
} else {
	await runRegistrationBenchmark();
}

async function runRegistrationBenchmark() {
	const tools = new Map();
	const started = performance.now();
	const { createFileTools } = await loadTypeScript("src/harness/tools/files/register.ts");
	const { bindFileWorkspace, localFileRoutes } = await loadTypeScript("src/harness/tools/files/workspace/bind.ts");
	const { lspManager } = await loadTypeScript("src/harness/workspace/lsp/index.ts");
	const { workspaceRegistrar } = await loadTypeScript("src/harness/tools/register.ts");
	const register = workspaceRegistrar(tool => tools.set(tool.name, tool), { registerTool() {}, prepared() {} });
	const files = createFileTools(register, () => {}, bindFileWorkspace(localFileRoutes(lspManager)));
	const registered = performance.now();
	const find = tools.get("find");
	if (find === undefined) throw new Error("find was not registered");
	const ctx = {
		cwd: fromRoot(""),
		sessionManager: {
			getLeafId: () => null,
			getSessionId: () => "file-tools-benchmark",
		},
	};
	try {
		const result = await find.execute("benchmark", { query: "register.ts", path: ["src/harness/tools/files"] }, undefined, undefined, ctx);
		if (result.details?.status === "failed") throw new Error(result.details.error.message);
		const completed = performance.now();
		console.log(JSON.stringify({ registrationMs: registered - started, firstToolMs: completed - registered }));
	} finally {
		await files.close({ reason: "quit" }, ctx);
	}
}

async function runSearchBenchmark() {
	const { findFiles } = await loadTypeScript("src/harness/tools/files/find/command.ts");
	const { GrepTool } = await loadTypeScript("src/harness/tools/files/grep/command.ts");
	const { FileToolsHost } = await loadTypeScript("src/harness/tools/files/runtime/host.ts");
	const { NodeNativeFileSystem } = await loadTypeScript("src/harness/workspace/filesystem/platform/node/native-filesystem.ts");

	const { FileToolsConfigProvider } = await loadTypeScript("src/harness/tools/files/config.ts");
	const config = await new FileToolsConfigProvider().load(fromRoot(""));
	if (config.status === "failed") throw new Error(config.error.message);
	const host = new FileToolsHost();
	const latencyHost = new FileToolsHost();
	let grepHost = new FileToolsHost();
	let grepTool = new GrepTool();
	const find = async (findHost) => {
		const opened = await findHost.open({ config, cwd: fromRoot(""), sessionId: "benchmark-find" });
		if (opened.status === "failed") return opened;
		try {
			return await findFiles({ query: "file tools config" }, opened);
		} finally {
			opened.dispose();
		}
	};
	const grep = async (params) => {
		const opened = await grepHost.open({ config, cwd: fromRoot(""), sessionId: "benchmark-grep" });
		if (opened.status === "failed") return opened;
		try {
			return await grepTool.execute(params, opened);
		} finally { opened.dispose(); }
	};
	try {
		const checkFind = result => assert(result.returned_matches > 0, `find: no matches for ${result.query}`);
		const coldFindMs = await measure(() => find(host), checkFind);
		const warmFindMs = await measure(() => find(host), checkFind);
		const latencyFindMs = await withOperationDelay(NodeNativeFileSystem.prototype, () => measure(() => find(latencyHost), checkFind));
		const target = { query: "createQueryPlan", path: ["src", "tests"] };
		const coldGrepMs = await measure(() => grep(target), checkGrepHit);
		const warmGrepMs = await measure(() => grep(target), checkGrepHit);

		grepTool.dispose();
		grepHost.dispose();
		grepTool = new GrepTool();
		grepHost = new FileToolsHost();
		const concurrentGrepMs = await measure(() => Promise.all([
			grep(target),
			grep({ ...target, query: "GrepDocuments" }),
		]), checkGrepHit);
		const broadGrepMs = await measure(() => grep({
			query: "File Tools",
			path: ["src", "tests", "docs", "agent"],
		}), result => {
			assert.equal(result.stats.text_hits, 0, `grep: expected zero text hits for ${result.query}`);
			assert(result.regions.some(region => region.query_match === "semantic" && region.kind !== "text"), "broad grep: no related code");
		});
		console.log(JSON.stringify({ coldFindMs, warmFindMs, latencyFindMs, coldGrepMs, warmGrepMs, concurrentGrepMs, broadGrepMs }));
	} finally {
		host.dispose();
		latencyHost.dispose();
		grepTool.dispose();
		grepHost.dispose();
	}
}

function checkGrepHit({ query, regions }) {
	assert(regions.some(region => region.query_match === "verified" && region.symbol === query), `grep: missing definition for ${query}`);
}

async function measure(operation, check) {
	const started = performance.now();
	const result = await operation();
	const elapsed = performance.now() - started;
	for (const value of Array.isArray(result) ? result : [result]) {
		if (value.status === "failed") throw new Error(value.error.message);
		check(value);
	}
	return elapsed;
}

async function withOperationDelay(prototype, measureFind) {
	const originals = new Map();
	try {
		for (const name of Object.getOwnPropertyNames(prototype)) {
			if (name === "constructor") continue;
			const method = prototype[name];
			originals.set(name, method);
			prototype[name] = async function (...args) {
				await new Promise(resolve => setTimeout(resolve, 2));
				return method.apply(this, args);
			};
		}
		return await measureFind();
	} finally {
		for (const [name, method] of originals) prototype[name] = method;
	}
}
