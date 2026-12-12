import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createSuiteRegistry, loadSuitePlugin } from "./benchmark/registry.mjs";
import { aggregateObjectSamples, numericMetricRows } from "./benchmark/stats.mjs";
import { benchmarkEnv, run } from "./benchmark/runtime.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const lazyWorker = fileURLToPath(new URL("./workers/bench-tokenizer-worker.mjs", import.meta.url));
const DEFAULT_SUITES = ["lazy", "file-tools", "file-search", "code-index", "web-tools"];
const options = readOptions(process.argv.slice(2));

if (options.help) {
	printHelp();
	process.exit(0);
}

const registry = createSuiteRegistry([
	{ id: "lazy", execute: () => runLazyComponentsSuite(), resultKey: "lazy" },
	{ id: "file-tools", execute: () => runExternalSuite("file-tools", "bench-file-tools.mjs", [`--runs=${options.runs}`]) },
	{ id: "file-search", execute: () => runExternalSuite("file-tools search", "bench-file-tools-search.mjs", [`--runs=${options.runs}`]) },
	{ id: "code-index", execute: () => runExternalSuite("code-index", "bench-code-index.mjs", [`--runs=${options.runs}`, "--sizes=4000,8000,16000"]) },
	{ id: "web-tools", execute: () => runExternalSuite("web-tools", "bench-web-tools.mjs", [`--runs=${options.runs}`]) },
]);
for (const pluginPath of options.pluginPaths) {
	const resolved = path.resolve(root, pluginPath);
	await loadSuitePlugin(registry, pathToFileURL(resolved).href);
}
const unknownSuites = [...options.suites].filter((suite) => !registry.has(suite));
if (unknownSuites.length > 0) throw new Error(`unknown suites: ${unknownSuites.join(", ")}`);

const environment = readEnvironment();
printEnvironment(environment, options);
const results = { environment, options: serializableOptions(options) };
for (const suiteId of options.suites) {
	const value = await registry.run(suiteId, { root, environment, options });
	if (value !== undefined) {
		const suite = registry.get(suiteId);
		results[suite?.resultKey ?? suiteId] = value;
	}
}

if (options.jsonPath !== undefined) {
	const target = path.resolve(root, options.jsonPath);
	await writeFile(target, `${JSON.stringify(results, null, 2)}\n`);
	console.log(`\nJSON report: ${target}`);
}

function runLazyComponentsSuite() {
	printHeading("Tokenizer cold/warm cost");
	const samples = [];
	for (let iteration = 0; iteration < options.warmups + options.runs; iteration += 1) {
		const value = JSON.parse(run(process.execPath, [lazyWorker], true));
		if (iteration >= options.warmups) samples.push(value);
	}
	console.table(numericMetricRows(samples));
	return { tokenizer: aggregateObjectSamples(samples) };
}

function runExternalSuite(label, scriptName, args) {
	if (options.runs < 3) {
		throw new Error(`${label} requires --runs >= 3`);
	}
	printHeading(`${label} specialized benchmark`);
	const script = fileURLToPath(new URL(`./${scriptName}`, import.meta.url));
	const result = spawnSync(process.execPath, [script, ...args], {
		cwd: root,
		env: benchmarkEnv(),
		stdio: "inherit",
	});
	if (result.error !== undefined) throw result.error;
	if (result.status !== 0) throw new Error(`${label} benchmark exited with ${result.status}`);
}

function readEnvironment() {
	return {
		timestamp: new Date().toISOString(),
		commit: run("git", ["rev-parse", "--short", "HEAD"], true),
		bun: process.versions.bun,
		platform: `${process.platform} ${os.release()} ${process.arch}`,
		cpu: os.cpus()[0]?.model ?? "unknown",
		logicalCpus: os.cpus().length,
	};
}

function printEnvironment(environment, benchmarkOptions) {
	console.log("o-pi comprehensive benchmark");
	console.table([{
		commit: environment.commit,
		bun: environment.bun,
		platform: environment.platform,
		cpu: environment.cpu,
		"logical CPUs": environment.logicalCpus,
		runs: benchmarkOptions.runs,
		warmups: benchmarkOptions.warmups,
		suites: [...benchmarkOptions.suites].join(", "),
	}]);
}

function printHeading(text) {
	console.log(`\n=== ${text} ===`);
}

function readOptions(args) {
	const help = args.includes("--help") || args.includes("-h");
	const quick = args.includes("--quick");
	const runs = readIntegerFlag(args, "--runs", quick ? 3 : 7, 1);
	const warmups = readIntegerFlag(args, "--warmups", quick ? 1 : Math.min(2, runs), 0);
	const suitesFlag = readStringFlag(args, "--suites");
	const suiteNames = suitesFlag === undefined || suitesFlag === "all" ? DEFAULT_SUITES : suitesFlag.split(",").filter(Boolean);
	if (suiteNames.length === 0) throw new Error("--suites must select at least one suite");
	const minimumThreeSuites = new Set(["file-tools", "file-search", "web-tools"]);
	if (runs < 3 && suiteNames.some((suite) => minimumThreeSuites.has(suite))) {
		throw new Error("file-tools, file-search and web-tools suites require --runs >= 3");
	}
	const jsonPath = readStringFlag(args, "--json");
	if (jsonPath === "") throw new Error("--json requires a non-empty path");
	const pluginPaths = args.filter((arg) => arg.startsWith("--plugin=")).map((arg) => arg.slice("--plugin=".length));
	if (pluginPaths.some((pluginPath) => pluginPath === "")) throw new Error("--plugin requires a non-empty path");
	const known = ["--help", "-h", "--quick"];
	for (const arg of args) {
		if (known.includes(arg)) continue;
		if (["--runs=", "--warmups=", "--suites=", "--json=", "--plugin="].some((prefix) => arg.startsWith(prefix))) continue;
		throw new Error(`unknown benchmark option: ${arg}`);
	}
	return { help, quick, runs, warmups, suites: new Set(suiteNames), jsonPath, pluginPaths };
}

function readIntegerFlag(args, name, fallback, minimum) {
	const value = Number(readStringFlag(args, name) ?? fallback);
	if (!Number.isInteger(value) || value < minimum) throw new Error(`${name} must be an integer >= ${minimum}`);
	return value;
}

function readStringFlag(args, name) {
	const prefix = `${name}=`;
	return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function serializableOptions(value) {
	return { ...value, suites: [...value.suites] };
}

function printHelp() {
	console.log(`Usage: bun run bench [options]

Options:
  --quick                 Use 3 measured runs and 1 warmup.
  --runs=N                Measured process-cold runs (default: 7).
  --warmups=N             Warmup runs for unified suites (default: min(2, runs)).
  --suites=LIST           Comma-separated suites or all.
                          lazy,file-tools,file-search,code-index,web-tools
  --json=PATH             Write structured unified-suite results to PATH.
  --plugin=PATH            Load an external suite module (repeatable).
  --help                  Show this help.

Examples:
  bun run bench
  bun run bench --quick
  bun run bench --runs=9 --suites=lazy --json=bench.json
`);
}
