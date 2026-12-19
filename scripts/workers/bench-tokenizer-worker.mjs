import { performance } from "node:perf_hooks";
import { loadTypeScript, writeJson } from "../benchmark/loader.mjs";

const { signal } = new AbortController();
const started = performance.now();
const module = await loadTypeScript("src/harness/context/token-counter.ts");
const imported = performance.now();
const firstO200k = await module.countContentTokens("benchmark English 中文 mixed input", { signal, modelId: "gpt-5" });
const firstO200kCompleted = performance.now();
const warmO200k = await module.countContentTokens("second benchmark 中文 input", { signal, modelId: "gpt-5" });
const warmO200kCompleted = performance.now();
const firstCl100k = await module.countContentTokens("benchmark legacy GPT tokenizer", { signal, modelId: "gpt-4" });
const firstCl100kCompleted = performance.now();
const warmCl100k = await module.countContentTokens("second legacy GPT input", { signal, modelId: "gpt-4" });
const warmCl100kCompleted = performance.now();
if (firstO200k !== 5 || warmO200k !== 4) throw new Error("o200k benchmark used an unexpected tokenizer");
if (firstCl100k !== 5 || warmCl100k !== 5) throw new Error("cl100k benchmark used an unexpected tokenizer");
writeJson({
	moduleImportMs: imported - started,
	firstO200kMs: firstO200kCompleted - imported,
	warmO200kMs: warmO200kCompleted - firstO200kCompleted,
	firstCl100kMs: firstCl100kCompleted - warmO200kCompleted,
	warmCl100kMs: warmCl100kCompleted - firstCl100kCompleted,
});
